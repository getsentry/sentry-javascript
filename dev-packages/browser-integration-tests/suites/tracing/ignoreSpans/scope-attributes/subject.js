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

// An undefined attribute is not sent, so the scope attribute applies
Sentry.startSpan({ name: 'undefined-span-attribute', attributes: { document_hid_once: undefined } }, () => {});

Sentry.withScope(scope => {
  scope.setAttributes({ document_hid_once: false, render_duration: { value: 150, unit: 'millisecond' } });
  Sentry.startSpan({ name: 'scope-attribute-with-unit' }, () => {});
});
