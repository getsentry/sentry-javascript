import { useConfirmLeave } from '@void/react';

export default function Page() {
  const leaving = useConfirmLeave(true);

  return leaving.asking ? <button onClick={leaving.leave}>Leave</button> : <p>Unsaved changes</p>;
}
