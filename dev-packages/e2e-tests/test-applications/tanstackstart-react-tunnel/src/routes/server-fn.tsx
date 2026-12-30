import { createFileRoute } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';

const getGreeting = createServerFn().handler(() => 'hello');

export const Route = createFileRoute('/server-fn')({
  loader: () => getGreeting(),
  component: () => <p>{Route.useLoaderData()}</p>,
});
