import { useEffect, useState } from "react";
import { detectHostEnvironment, tierLabel } from "./lib/host/detect";
import { log } from "./lib/telemetry";
import { TransparencyConsole } from "./components/TransparencyConsole";
import { IndexPage } from "./pages/Index";
import { AgentPage } from "./pages/Agent";
import { WizardPage } from "./pages/Wizard";
import { ConsolePage } from "./pages/Console";

/** Hash routing — no server rewrites exist on the Bulletin virtual FS. */
function useHashRoute(): string {
  const [route, setRoute] = useState(() => window.location.hash.slice(1) || "/");
  useEffect(() => {
    const onChange = () => setRoute(window.location.hash.slice(1) || "/");
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function App() {
  const route = useHashRoute();
  const env = detectHostEnvironment();

  useEffect(() => {
    log({
      kind: "host",
      summary: `environment detected: ${env} — ${
        env === "standalone"
          ? "read-only browsing; connect appears at the first signing moment"
          : "host accounts and signing available via the container bridge"
      }`,
    });
  }, [env]);

  let page;
  if (route.startsWith("/agent/")) page = <AgentPage agentKey={route.slice("/agent/".length)} />;
  else if (route.startsWith("/create")) page = <WizardPage />;
  else if (route.startsWith("/console")) page = <ConsolePage env={env} />;
  else page = <IndexPage />;

  const active = (prefix: string) =>
    (prefix === "/" ? route === "/" : route.startsWith(prefix)) ? "active" : "";

  return (
    <>
      <header className="topbar">
        <a className="wordmark" href="#/">Mandate</a>
        <nav>
          <a className={active("/")} href="#/">Agents</a>
          <a className={active("/create")} href="#/create">Create</a>
          <a className={active("/console")} href="#/console">Console</a>
        </nav>
        <span className="tier">{tierLabel(env)}</span>
      </header>
      <main>{page}</main>
      <TransparencyConsole />
    </>
  );
}
