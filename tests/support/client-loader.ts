import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import type { TestDom } from "./dom.js";

interface ClientPlugin {
  apply(ctx: Context): void;
  inject: string[];
}

interface Registration {
  id: string;
  factory(require: (specifier: string) => unknown): unknown;
}

export async function createClientLoader(win: TestDom["window"]) {
  const modules: Record<string, unknown> = {
    react: await import("react"),
    "react/jsx-runtime": await import("react/jsx-runtime"),
    "react-dom": await import("react-dom"),
    "react-dom/client": await import("react-dom/client"),
    "@deepseek-ai/cordis": await import("@deepseek-ai/cordis"),
  };
  const requiredSpecifiers: string[] = [];
  function load<T = ClientPlugin>(code: string) {
    const loaded: { id: string; exports: T }[] = [];
    const loader = {
      load({ id, factory }: Registration) {
        const exports = factory((specifier) => {
          requiredSpecifiers.push(specifier);
          if (!Object.hasOwn(modules, specifier)) throw new Error(`unavailable client module: ${specifier}`);
          return modules[specifier];
        });
        loaded.push({ id, exports: exports as T });
      },
    };
    Object.assign(win, { __ModuleLoader__: loader });
    new Function("window", code)(win);
    return loaded;
  }

  function bundle<T = ClientPlugin>(id: string, relativePath: string) {
    const code = readFileSync(join(import.meta.dir, "..", "..", relativePath), "utf8");
    const found = load<T>(code).find((entry) => entry.id === id);
    if (found === undefined) throw new Error(`bundle ${id} did not register`);
    return found;
  }

  const slotsId = "@deepseek-ai/dsh-client-ui-slots";
  const slots = bundle<typeof import("@deepseek-ai/dsh-client-ui-slots/client")>(slotsId, `node_modules/${slotsId}/lib/client.js`);
  modules[`${slotsId}/client`] = slots.exports;
  requiredSpecifiers.length = 0;
  return { bundle, load, requiredSpecifiers, standardHookPropName: slots.exports.standardHookPropName };
}
