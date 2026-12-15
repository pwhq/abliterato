'use strict';

function text(value, max, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`Give ${field} between 1 and ${max} characters.`);
  return value.trim();
}

function questionSet(input) {
  if (!Array.isArray(input) || !input.length || input.length > 4) throw new Error('Ask one to four related questions.');
  return input.map(item => {
    const question = text(item?.question, 500, 'the question');
    const choices = item.options ?? [];
    if (!Array.isArray(choices) || choices.length > 6) throw new Error('Give up to six choices per question.');
    if (item.multiple !== undefined && typeof item.multiple !== 'boolean') throw new Error('Set multiple to true or false.');
    const options = choices.map(choice => {
      const label = text(choice?.label, 100, 'each choice');
      if (choice.recommended !== undefined && typeof choice.recommended !== 'boolean') throw new Error('Mark a recommendation with recommended: true.');
      const recommended = choice.recommended === true;
      const description = !recommended && (choice.description === undefined || choice.description === '')
        ? '' : text(choice.description, 400, 'the choice explanation');
      return { label, description, recommended };
    });
    if (new Set(options.map(o => o.label.toLowerCase())).size !== options.length) throw new Error('Give each choice a distinct label.');
    if (options.filter(o => o.recommended).length > 1) throw new Error('Recommend at most one choice per question.');
    options.sort((a, b) => Number(b.recommended) - Number(a.recommended));
    return { question, multiple: item.multiple === true, options };
  });
}

function questionText(questions) {
  return questions.map(q => [q.question, ...q.options.map(o =>
    `- ${o.label}${o.recommended ? ' (Recommended)' : ''}${o.description ? ': ' + o.description : ''}`)].join('\n')).join('\n\n');
}

function answerText(questions, answers) {
  if (!Array.isArray(answers) || answers.length !== questions.length) throw new Error('Answer each question before submitting.');
  return questions.map((q, i) => {
    const answer = answers[i], selected = answer?.selected;
    if (!Array.isArray(selected) || selected.length > q.options.length || new Set(selected).size !== selected.length)
      throw new Error('Choose an option shown for this question.');
    const values = [];
    for (const index of selected) {
      if (!Number.isInteger(index) || index < 0 || index >= q.options.length) throw new Error('Choose an option shown for this question.');
      values.push(q.options[index].label);
    }
    if (answer.text !== undefined && answer.text !== '') values.push(text(answer.text, 2000, 'your answer'));
    if (!values.length || (!q.multiple && values.length !== 1)) throw new Error(q.multiple ? 'Choose at least one answer.' : 'Choose one answer.');
    return `${q.question}\n${values.join('; ')}`;
  }).join('\n\n');
}

module.exports = { questionSet, questionText, answerText };
