'use strict';

const value = document.getElementById('value');

question.get().then((q) => {
  document.getElementById('message').textContent = q.message;
  value.value = q.value;
  value.select();
});
document.getElementById('form').onsubmit = (event) => {
  event.preventDefault();
  question.answer(value.value);
};
document.getElementById('cancel').onclick = () => question.answer(null);
document.onkeydown = (event) => {
  if (event.key === 'Escape') question.answer(null);
};
