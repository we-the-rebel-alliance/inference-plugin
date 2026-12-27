import type * as z from "zod"
import { InferenceError } from "./errors.js"
import type { QuestionInput } from "./contracts.js"

// The System One wire shape of one question, shared by the decisions adapter and the canonical question-set digest, so
// the digest a report binds and Models records on its usage event are computed over exactly the same value.

type Question = z.infer<typeof QuestionInput>

/** The question types this version implements. Box is documented for Jev but not adopted (no region representation). */
export const IMPLEMENTED_QUESTION_TYPES: readonly string[] = ["noul", "choice", "score"]

export function wireQuestion(question: Question): Record<string, unknown> {
  switch (question.type) {
    case "noul":
      return { type: "noul", instructions: question.prompt }
    case "choice":
      return { type: "choice", instructions: question.prompt, criteria: Object.fromEntries(question.options.map((option) => [option.id, option.description])) }
    case "score":
      // Levels are positions: the answer's score and probabilities index this list, low to high.
      return { type: "score", instructions: question.prompt, criteria: question.levels.map((level) => level.description) }
    case "box":
      throw new InferenceError("CAPABILITY_UNSUPPORTED", "Box questions are not supported in this version: there is no reviewed image-region representation.")
  }
}

/** Every question in the wire vocabulary sent to POST /v1/systemone. */
export function wireQuestions(questions: Readonly<Record<string, Question>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(questions).map(([key, question]) => [key, wireQuestion(question)]))
}
