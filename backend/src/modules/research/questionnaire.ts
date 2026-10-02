// One encoding for questionnaire answers, shared by the participant route and
// the synthetic runner (contract C17): researchers compare human and
// synthetic rows column by column, so the same answer must be stored the
// same way whoever gave it.

export const AGREEMENT_LABELS = ['', 'Strongly disagree', 'Disagree', 'Neither agree nor disagree', 'Agree', 'Strongly agree'] as const;

/** Question types answered on the 1–5 scale (stored in `answerValue`). */
export function isScaleQuestion(questionType: string): boolean {
  return questionType === 'agreement' || questionType === 'likert';
}

/**
 * Stored `answerText`/`answerValue` of one answer. Scale questions keep the
 * integer in `answerValue` and a readable text (the agreement label, or the
 * number for a Likert item); text questions keep the trimmed text and a null
 * value. Callers validate presence (scale value / non-empty text) first.
 */
export function encodeQuestionnaireAnswer(
  questionType: string,
  answer: { answerText?: string | null; answerValue?: number | null },
): { answerText: string; answerValue: number | null } {
  if (isScaleQuestion(questionType)) {
    const value = answer.answerValue ?? 0;
    return {
      answerText: questionType === 'agreement' ? AGREEMENT_LABELS[value] ?? String(value) : String(value),
      answerValue: value,
    };
  }
  return { answerText: (answer.answerText ?? '').trim(), answerValue: null };
}
