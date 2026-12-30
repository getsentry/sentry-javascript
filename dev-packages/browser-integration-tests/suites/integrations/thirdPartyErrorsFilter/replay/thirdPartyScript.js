// Replay wraps this setter. The browser throws, because there is no such input.
const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
set.call(document.querySelector('#missing-input'), 'text');
