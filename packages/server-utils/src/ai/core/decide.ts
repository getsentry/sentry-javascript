import { isPlainObject, stringify } from '@sentry/core';
import { mapObjectValues } from './utils';

/** Serialize the `state` and `questions` of a decide request, with yes/no questions as `noul`. */
export function getEvaluationInputMessages(request: Record<string, unknown>): string | undefined {
  const { questions } = request;
  return stringify([
    {
      type: 'evaluation',
      state: request.state,
      questions: isPlainObject(questions)
        ? mapObjectValues(questions, question =>
            isYesNoType(question.type) ? { ...question, type: 'noul' } : question,
          )
        : questions,
    },
  ]);
}

/** Serialize the `answers` of a decide result, with yes/no answers as `noul`. */
export function getEvaluationOutputMessages(answers: unknown): string | undefined {
  return stringify([
    {
      type: 'evaluation',
      answers: isPlainObject(answers)
        ? mapObjectValues(answers, answer => {
            const { probability, ...rest } = answer;
            return isYesNoType(answer.type) && typeof probability === 'number'
              ? { ...rest, type: 'noul', noul: probability }
              : answer;
          })
        : answers,
    },
  ]);
}

/** The AI SDK names Jev's yes/no `noul` type `boolean`, and OpenAI decisions names it `predicate`. */
function isYesNoType(type: unknown): boolean {
  return type === 'boolean' || type === 'predicate';
}
