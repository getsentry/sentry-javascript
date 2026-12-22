function load(): string {
  if (typeof window !== 'undefined') {
    throw new Error('module-evaluation-error');
  }
  return 'loaded';
}

export const loaded = load();
