import { describe, expect, it } from 'vitest';
import { getEvaluationInputMessages, getEvaluationOutputMessages } from '../../../../../src/ai/core/decide';

describe('getEvaluationInputMessages', () => {
  function recordedQuestions(questions: unknown): unknown {
    return JSON.parse(getEvaluationInputMessages({ state: 'I was charged twice.', questions })!)[0].questions;
  }

  it.each(['boolean', 'predicate'])('records `%s` questions as `noul`', type => {
    const questions = recordedQuestions({
      wantsRefund: {
        type,
        instructions: 'Is a refund requested?',
        criteria: { true: 'Asks for money back', false: 'Anything else' },
      },
    });

    expect(questions).toEqual({
      wantsRefund: {
        type: 'noul',
        instructions: 'Is a refund requested?',
        criteria: { true: 'Asks for money back', false: 'Anything else' },
      },
    });
  });

  it('keeps `noul`, `choice` and `score` questions as they are', () => {
    const questions = {
      authIssue: { type: 'noul', instructions: 'Is there a login problem?' },
      department: { type: 'choice', criteria: { billing: 'Charges and refunds', technical: 'Bugs and outages' } },
      urgency: { type: 'score', criteria: ['low', 'medium', 'high'] },
    };

    expect(recordedQuestions(questions)).toEqual(questions);
  });

  it('keeps questions that are not keyed by name as they are', () => {
    const questions = [{ type: 'boolean', instructions: 'Is a refund requested?' }];

    expect(recordedQuestions(questions)).toEqual(questions);
  });
});

describe('getEvaluationOutputMessages', () => {
  function recordedAnswers(answers: unknown): unknown {
    return JSON.parse(getEvaluationOutputMessages(answers)!)[0].answers;
  }

  it.each(['boolean', 'predicate'])('records `%s` answers as `noul` with the probability in `noul`', type => {
    expect(recordedAnswers({ wantsRefund: { type, probability: 0.97 } })).toEqual({
      wantsRefund: { type: 'noul', noul: 0.97 },
    });
  });

  it('keeps `noul`, `choice`, `score` and `refusal` answers as they are', () => {
    const answers = {
      authIssue: { type: 'noul', noul: 0.98 },
      department: { type: 'choice', choice: 'billing', confidence: 0.28, probabilities: { billing: 0.64 } },
      urgency: { type: 'score', score: 1.8, probabilities: { '0': 0, '1': 0.2, '2': 0.8 } },
      damaged: { type: 'refusal' },
    };

    expect(recordedAnswers(answers)).toEqual(answers);
  });

  it('keeps a yes/no answer without a probability as it is', () => {
    const answers = { wantsRefund: { type: 'boolean', value: true } };

    expect(recordedAnswers(answers)).toEqual(answers);
  });

  it('keeps answers that are not keyed by name as they are', () => {
    const answers = [{ type: 'predicate', probability: 0.97 }];

    expect(recordedAnswers(answers)).toEqual(answers);
  });
});
