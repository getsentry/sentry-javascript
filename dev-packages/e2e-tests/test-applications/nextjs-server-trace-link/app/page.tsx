import Link from 'next/link';

export default function Page() {
  return (
    <main>
      <h1>server trace link test app</h1>
      <Link href="/users/123">User 123</Link>
    </main>
  );
}
