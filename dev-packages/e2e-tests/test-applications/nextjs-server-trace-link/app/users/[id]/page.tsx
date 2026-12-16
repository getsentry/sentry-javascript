import { headers } from 'next/headers';
import { UserDetails } from './UserDetails';

export const dynamic = 'force-dynamic';

export default async function UserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const host = (await headers()).get('host') ?? 'localhost:3000';

  await new Promise(resolve => setTimeout(resolve, 150));
  const profile = await fetch(`http://${host}/api/user/${id}?source=server`, { cache: 'no-store' }).then(res =>
    res.json(),
  );

  return (
    <main>
      <h1>User {id}</h1>
      <pre id="server-profile">{JSON.stringify(profile)}</pre>
      <UserDetails id={id} />
    </main>
  );
}
