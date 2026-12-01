import path from "node:path";
import { fileURLToPath } from "node:url";

/** Arguments for the loopback-only renderer. PlantUML picoweb binds 0.0.0.0 and is not used. */
export function localPumlJavaArgs(jarPath: string, port: number) {
	return [
		"-Djava.awt.headless=true",
		"--add-modules", "jdk.httpserver",
		"-cp", `${jarPath}${path.delimiter}${fileURLToPath(new URL("../plantuml-local/", import.meta.url))}`,
		"LocalPuml",
		"127.0.0.1",
		String(port),
	];
}
