import { node } from './tool-card.js';

function questionField(question, name, saved) {
  const field = node('fieldset'), legend = node('legend', question.question);
  field.append(legend);
  const own = node('textarea');
  own.rows = 2;
  own.maxLength = 2000;
  own.value = saved?.text || '';
  own.setAttribute('aria-label', `Your answer: ${question.question}`);
  const inputs = [];
  let custom;
  if (question.options.length) {
    field.append(node('p', question.multiple ? 'Select all that apply.' : 'Choose one.', 'question-hint'));
    for (const [i, option] of [...question.options, { label: 'Write my own answer' }].entries()) {
      const row = node('label', null, 'question-option'), input = node('input'), copy = node('span');
      input.type = question.multiple ? 'checkbox' : 'radio';
      input.name = name;
      const label = node('span', option.label, 'question-label');
      label.id = `${name}-${i}`;
      input.setAttribute('aria-labelledby', label.id);
      if (option.recommended) label.append(' ', node('small', 'Recommended', 'question-recommendation'));
      copy.append(label);
      if (option.description) {
        const reason = node('span', option.description, 'question-reason');
        reason.id = `${label.id}-reason`;
        input.setAttribute('aria-describedby', reason.id);
        copy.append(reason);
      }
      row.append(input, copy);
      field.append(row);
      if (i < question.options.length) {
        input.checked = saved?.selected.includes(i) || false;
        inputs.push(input);
      } else {
        custom = input;
        custom.checked = saved?.custom || false;
      }
    }
  }
  field.append(own);
  return { field, read() {
    own.hidden = !!custom && !custom.checked;
    const selected = inputs.flatMap((input, i) => input.checked ? [i] : []);
    return { selected, custom: !own.hidden, text: own.value };
  } };
}

export function questionCard(request, draft, onSubmit) {
  const form = node('form', null, 'question-card');
  form.setAttribute('aria-label', 'Questions from Abliterato');
  const fields = request.questions.map((q, i) => questionField(q, `question-${request.ticket}-${i}`, draft.answers[i]));
  const footer = node('div', null, 'question-footer'), error = node('p', null, 'question-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const submit = node('button', 'Submit Answers', 'work-button ink');
  submit.type = 'submit';
  submit.dataset.ico = 'check';
  footer.append(error, submit);
  form.append(...fields.map(group => group.field), footer);
  let sending = false;
  function update() {
    const answers = fields.map(group => group.read());
    draft.answers = answers;
    submit.disabled = sending || answers.some(a => a.custom ? !a.text.trim() : !a.selected.length);
  }
  form.oninput = update;
  form.onchange = update;
  update();
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    sending = true;
    submit.disabled = true;
    error.hidden = true;
    try { await onSubmit(draft.answers.map(a => ({ selected: a.selected, text: a.custom ? a.text.trim() : '' }))); }
    catch (e) { error.textContent = e.message; error.hidden = false; }
    finally { sending = false; update(); }
  };
  return { box: form };
}
