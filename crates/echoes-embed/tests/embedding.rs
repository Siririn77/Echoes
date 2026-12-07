use echoes_embed::{
    Embedder, LocalEmbedder, chunk_text, cosine_similarity, decode_vector, encode_vector,
};

#[test]
fn vector_codec_is_little_endian_base64_and_accepts_json_arrays() {
    let encoded = encode_vector(&[1.0, -2.5, 0.25]);
    assert_eq!(decode_vector(&encoded).unwrap(), vec![1.0, -2.5, 0.25]);
    assert_eq!(decode_vector("[1,0.5,-2]").unwrap(), vec![1.0, 0.5, -2.0]);
    assert!(decode_vector("not base64").is_none());
    assert_eq!(cosine_similarity(&[1.0, 0.0], &[1.0, 0.0]), 1.0);
    assert_eq!(cosine_similarity(&[0.0, 0.0], &[1.0, 0.0]), 0.0);
}

#[test]
fn chunks_respect_utf16_boundaries_and_sentence_overlap() {
    let body = "The service keeps its runbook in operations. ".repeat(40);
    let chunks = chunk_text(&body, 120, 800);
    assert!(chunks.len() > 4);
    assert_eq!(chunks[0].start, 0);
    assert_eq!(chunks.last().unwrap().end, body.encode_utf16().count());
    assert!(chunks.iter().all(|chunk| chunk.end - chunk.start <= 120));
    for pair in chunks.windows(2) {
        assert!(pair[0].start <= pair[1].start);
        assert!(pair[1].start < pair[1].end);
    }
    assert!(chunk_text("short", 120, 800).is_empty());
}

#[test]
fn local_model_identity_is_versioned_and_multilingual() {
    let embedder = LocalEmbedder::from_env();
    assert_eq!(
        embedder.model_id(),
        "local:intfloat/multilingual-e5-small:v1"
    );
    assert_eq!(embedder.query_text("deploy"), "query: deploy");
    assert_eq!(
        embedder.passage_text("Docker deployment"),
        "passage: Docker deployment"
    );
}
