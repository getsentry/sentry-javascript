'use client';

import { loaded } from './throws-in-browser';

export default function Page() {
  return <p>{loaded}</p>;
}
