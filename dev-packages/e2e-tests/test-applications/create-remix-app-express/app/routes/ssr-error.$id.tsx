import { useParams } from '@remix-run/react';

export default function SSRError() {
  const { id } = useParams();

  const data = ['err'].map(() => {
    // The id keeps errors of parallel tests distinct, so Dedupe does not drop them.
    throw new Error(`Sentry SSR Test Error ${id}`);
  });

  return <div>{data}</div>;
}
