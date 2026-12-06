const CORRECTION_PATTERNS = [
  /(?:^|[\s,.;:!?])(?:нет|не так|неправильно|на самом деле|исправь|верни|ты забыл|я же (?:сказал|просил|говорил)|я уже (?:сказал|просил|говорил))(?=$|[\s,.;:!?])/iu,
  /(?:^|[\s,.;:!?])(?:no,?\s+use|that'?s (?:wrong|not)|not what i (?:asked|said)|i (?:already )?(?:said|told you)|you forgot|instead|incorrect|fix (?:it|this))(?=$|[\s,.;:!?])/iu,
  /(?:不对|不是这个|错了|我说过|你忘了|应该是|不是这样|改一下)/u,
];

const CONFIRMATION_PATTERNS = [
  /(?:^|[\s,.;:!?])(?:верно|именно так|точно так|то, что нужно|сработало|получилось|так и надо)(?=$|[.!?,;:])/iu,
  /(?:^|[\s,.;:!?])(?:правильно|отлично)(?=$|[.!?])/iu,
  /(?:^|[\s,.;:!?])(?:exactly|that'?s right|that is right|that worked|it worked|spot on|well done)(?=$|[.!?,;:])/iu,
  /(?:^|[\s,.;:!?])(?:perfect|correct)(?=$|[.!?])/iu,
  /(?:^|[，。！？\s])(?:对|就是这样|没错|正确|成功了)(?=$|[，。！？\s])/u,
];

const NEGATED_CONFIRMATION = /(?:не\s+(?:верно|правильно|так)|not\s+(?:right|correct)|不对|不正确)/iu;
const QUESTION_END = /[?？]\s*$/u;

export function detectCorrection(text) {
  const value = String(text ?? '').trim();
  if (!value) return { isCorrection: false };
  return { isCorrection: CORRECTION_PATTERNS.some((pattern) => pattern.test(value)) };
}

export function detectConfirmation(text) {
  const value = String(text ?? '').trim();
  if (!value || QUESTION_END.test(value)) return { isConfirmation: false };
  if (NEGATED_CONFIRMATION.test(value)) return { isConfirmation: false };
  return { isConfirmation: CONFIRMATION_PATTERNS.some((pattern) => pattern.test(value)) };
}
