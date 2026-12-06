const CORRECTION_PATTERNS = [
  /(?:^|[\s,.;:!?])(?:нет|не так|неправильно|на самом деле|исправь|верни|ты забыл|я же (?:сказал|просил|говорил)|я уже (?:сказал|просил|говорил))(?=$|[\s,.;:!?])/iu,
  /(?:^|[\s,.;:!?])(?:no,?\s+use|that'?s (?:wrong|not)|not what i (?:asked|said)|i (?:already )?(?:said|told you)|you forgot|instead|incorrect|fix (?:it|this))(?=$|[\s,.;:!?])/iu,
  /(?:不对|不是这个|错了|我说过|你忘了|应该是|不是这样|改一下)/u,
];

export function detectCorrection(text) {
  const value = String(text ?? '').trim();
  if (!value) return { isCorrection: false };
  return { isCorrection: CORRECTION_PATTERNS.some((pattern) => pattern.test(value)) };
}
