import { Link } from '@void/react';

export default function Page() {
  return (
    <>
      <p>Page</p>
      <Link href="/users/42">User</Link>
      <Link href="/moved">Moved</Link>
    </>
  );
}
