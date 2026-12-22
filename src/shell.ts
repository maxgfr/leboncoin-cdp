/** One argument of a generated shell command: single-quoted unless every character is plain. */
export function shellArg(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** A command line to print for the user or the agent to run: every argument quoted as needed. */
export function shellCommand(...args: string[]): string {
  return args.map(shellArg).join(" ");
}
