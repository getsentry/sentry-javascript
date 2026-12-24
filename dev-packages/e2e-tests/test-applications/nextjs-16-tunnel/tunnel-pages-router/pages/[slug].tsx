export default function Page() {
  return <p>Never rendered</p>;
}

export function getServerSideProps() {
  return { notFound: true };
}
