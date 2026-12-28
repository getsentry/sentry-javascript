// Only the client test renders this route. Dedupe drops an error that equals the previous one, so a test that rendered
// `/ssr-error` at the same time in another worker would lose its event.
export default function SSRErrorClient() {
  const data = ['err'].map(() => {
    throw new Error('Sentry Client SSR Test Error');
  });

  return <div>{data}</div>;
}
