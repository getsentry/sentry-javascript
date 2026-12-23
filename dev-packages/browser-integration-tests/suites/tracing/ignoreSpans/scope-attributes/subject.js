Sentry.getGlobalScope().setAttribute('document_hid_once', false);

Sentry.startSpan({ name: 'before-hidden' }, () => {
  // The filter runs at span start, so this change does not affect the active span
  Sentry.getGlobalScope().setAttribute('document_hid_once', true);
});

Sentry.startSpan({ name: 'after-hidden' }, () => {
  Sentry.startSpan({ name: 'child-of-ignored' }, () => {});
});

// The attributes of the span take precedence over scope attributes
Sentry.startSpan({ name: 'span-attribute-wins', attributes: { document_hid_once: false } }, () => {});
