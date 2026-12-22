import readline from "node:readline";

/**
 * Ask a y/N question on the terminal. Anything but an explicit yes is a no, and so
 * is an input that ends without an answer (no terminal, Ctrl-D): left pending, the
 * process would exit 0 with nothing done and nothing said.
 */
export function promptYesNo(question: string, input: NodeJS.ReadableStream = process.stdin): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output: process.stdout });
    rl.once("close", () => resolve(false));
    rl.question(question, (answer) => {
      resolve(/^y(es)?$/i.test(answer.trim()));
      rl.close();
    });
  });
}
