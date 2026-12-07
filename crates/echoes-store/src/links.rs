use crate::{Database, Result, StoreError};
use echoes_domain::{LinkRelation, has_negation, now_iso, word_tokens};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashSet;

fn relation(value: &str) -> Result<LinkRelation> {
    match value {
        "relates_to" => Ok(LinkRelation::RelatesTo),
        "supersedes" => Ok(LinkRelation::Supersedes),
        "derived_from" => Ok(LinkRelation::DerivedFrom),
        "contradicts" => Ok(LinkRelation::Contradicts),
        other => Err(StoreError::Domain(format!(
            "unknown link relation \"{other}\""
        ))),
    }
}

impl Database {
    /// A proposed edge stays in `link_meta` until somebody confirms it.
    pub fn add_link(
        &self,
        src: &str,
        dst: &str,
        relation_name: &str,
        origin: &str,
        note: Option<&str>,
        created_by: &str,
    ) -> Result<bool> {
        let relation = relation(relation_name)?;
        let origin = if origin == "confirmed" {
            "confirmed"
        } else {
            "proposed"
        };
        let now = now_iso();
        let exists = self
            .connection()
            .query_row("SELECT 1 FROM memories WHERE id=?1", [dst], |row| {
                row.get::<_, i64>(0)
            })
            .optional()?
            .is_some();
        if !exists {
            return Ok(false);
        }
        self.connection().execute(
            "INSERT INTO link_meta(src,dst,relation,origin,confidence,note,created_by,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(src,dst,relation) DO UPDATE SET origin=excluded.origin, note=excluded.note, confidence=excluded.confidence",
            params![src, dst, relation.as_str(), origin, 0.6, note, created_by, now],
        )?;
        if origin == "confirmed" {
            self.connection().execute(
                "INSERT OR IGNORE INTO links(src,dst,relation,created_at) VALUES(?1,?2,?3,?4)",
                params![src, dst, relation.as_str(), now],
            )?;
        }
        Ok(true)
    }

    pub fn list_links(&self, origin: Option<&str>) -> Result<Vec<Value>> {
        let mut statement = self.connection().prepare(
            "SELECT m.src,m.dst,m.relation,m.origin,m.confidence,m.note,m.created_by,m.decided_by,m.created_at, \
             a.title,a.scope,b.title,b.scope \
             FROM link_meta m LEFT JOIN memories a ON a.id=m.src LEFT JOIN memories b ON b.id=m.dst \
             WHERE (?1 IS NULL OR m.origin=?1) ORDER BY m.created_at DESC LIMIT 500",
        )?;
        let rows = statement.query_map([origin], |row| {
            Ok(json!({
                "fromId": row.get::<_, String>(0)?,
                "toId": row.get::<_, String>(1)?,
                "relation": row.get::<_, String>(2)?,
                "origin": row.get::<_, String>(3)?,
                "confidence": row.get::<_, f64>(4)?,
                "note": row.get::<_, Option<String>>(5)?,
                "createdBy": row.get::<_, Option<String>>(6)?,
                "decidedBy": row.get::<_, Option<String>>(7)?,
                "createdAt": row.get::<_, String>(8)?,
                "fromTitle": row.get::<_, Option<String>>(9)?,
                "fromScope": row.get::<_, Option<String>>(10)?,
                "toTitle": row.get::<_, Option<String>>(11)?,
                "toScope": row.get::<_, Option<String>>(12)?,
            }))
        })?;
        Ok(rows.filter_map(std::result::Result::ok).collect())
    }

    /// Accepting an edge writes the confirmed row; rejecting drops the proposal.
    pub fn decide_link(
        &self,
        src: &str,
        dst: &str,
        relation_name: &str,
        accept: bool,
        decided_by: &str,
    ) -> Result<bool> {
        let relation = relation(relation_name)?;
        let now = now_iso();
        let updated = self.connection().execute(
            "UPDATE link_meta SET origin=?4, decided_by=?5, decided_at=?6 WHERE src=?1 AND dst=?2 AND relation=?3",
            params![src, dst, relation.as_str(), if accept { "confirmed" } else { "rejected" }, decided_by, now],
        )?;
        if updated == 0 {
            return Ok(false);
        }
        if accept {
            self.connection().execute(
                "INSERT OR IGNORE INTO links(src,dst,relation,created_at) VALUES(?1,?2,?3,?4)",
                params![src, dst, relation.as_str(), now],
            )?;
        } else {
            self.connection().execute(
                "DELETE FROM links WHERE src=?1 AND dst=?2 AND relation=?3",
                params![src, dst, relation.as_str()],
            )?;
        }
        Ok(true)
    }

    pub fn link_counts(&self) -> Result<(i64, i64)> {
        let confirmed = self
            .connection()
            .query_row("SELECT COUNT(*) FROM links", [], |row| row.get(0))?;
        let pending = self.connection().query_row(
            "SELECT COUNT(*) FROM link_meta WHERE origin='proposed'",
            [],
            |row| row.get(0),
        )?;
        Ok((confirmed, pending))
    }

    /// Explicit contradictions plus same-scope pairs whose wording overlaps but
    /// whose negation polarity differs. Heuristic, reported for review only.
    pub fn conflicts(&self) -> Result<Vec<Value>> {
        let mut out = vec![];
        let mut statement = self.connection().prepare(
            "SELECT l.src,l.dst,a.title,b.title FROM links l \
             JOIN memories a ON a.id=l.src JOIN memories b ON b.id=l.dst \
             WHERE l.relation='contradicts' AND a.status='active' AND b.status='active'",
        )?;
        let explicit = statement.query_map([], |row| {
            Ok(json!({
                "fromId": row.get::<_, String>(0)?,
                "toId": row.get::<_, String>(1)?,
                "fromTitle": row.get::<_, String>(2)?,
                "toTitle": row.get::<_, String>(3)?,
                "explicit": true,
            }))
        })?;
        out.extend(explicit.filter_map(std::result::Result::ok));

        let mut statement = self.connection().prepare(
            "SELECT id,scope,title,body FROM memories WHERE status='active' ORDER BY updated_at DESC LIMIT 400",
        )?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })?
            .filter_map(std::result::Result::ok)
            .collect::<Vec<_>>();
        for (index, (id, scope, title, body)) in rows.iter().enumerate() {
            let left = tokens(title, body);
            let left_polarity = has_negation(&format!("{title} {body}"));
            for (other_id, other_scope, other_title, other_body) in rows.iter().skip(index + 1) {
                if scope != other_scope {
                    continue;
                }
                let right = tokens(other_title, other_body);
                let overlap = left.intersection(&right).count() as f64
                    / left.union(&right).count().max(1) as f64;
                let right_polarity = has_negation(&format!("{other_title} {other_body}"));
                if overlap >= 0.45 && left_polarity != right_polarity {
                    out.push(json!({
                        "fromId": id,
                        "toId": other_id,
                        "fromTitle": title,
                        "toTitle": other_title,
                        "explicit": false,
                    }));
                    if out.len() >= 50 {
                        return Ok(out);
                    }
                }
            }
        }
        Ok(out)
    }
}

fn tokens(title: &str, body: &str) -> HashSet<String> {
    let mut set = HashSet::new();
    for token in word_tokens(&format!("{title} {body}")) {
        if token.chars().count() > 2 {
            set.insert(token);
        }
    }
    set
}
