import { app } from "electron";

export function configureProbeProfile() {
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => undefined);
  const argument = (name: string): string => {
    const key = `--${name}`;
    for (const entry of process.argv) {
      const separator = entry.indexOf("=");
      if (separator > 0 && entry.slice(0, separator) === key) return entry.slice(separator + 1);
    }
    throw new Error(`Missing ${key}=`);
  };
  const userDataPath = argument("user-data");
  app.setPath("userData", userDataPath);
  return { argument, userDataPath };
}
