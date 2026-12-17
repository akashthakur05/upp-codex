interface QuestionOptionFields {
  options?: readonly unknown[]
  option_1?: unknown
  option_2?: unknown
  option_3?: unknown
  option_4?: unknown
}

export function getQuestionOptions(question: QuestionOptionFields): string[] {
  if (question.options?.length) {
    return question.options.map(option => String(option ?? ""))
  }

  return [
    question.option_1,
    question.option_2,
    question.option_3,
    question.option_4,
  ].map(option => String(option ?? ""))
}

export function getOptionLabel(index: number): string {
  if (!Number.isInteger(index) || index < 0) return ""

  let value = index + 1
  let label = ""
  while (value > 0) {
    value -= 1
    label = String.fromCharCode(65 + (value % 26)) + label
    value = Math.floor(value / 26)
  }
  return label
}
