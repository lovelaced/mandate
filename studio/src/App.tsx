import { useEffect, useState } from "react";
import { detectHostEnvironment, tierLabel } from "./lib/host/detect";
import { log } from "./lib/telemetry";
import { TransparencyConsole } from "./components/TransparencyConsole";
import { ThemeToggle } from "./components/ThemeToggle";
import { LandingPage } from "./pages/Landing";
import { RegistryPage } from "./pages/Index";
import { AgentPage } from "./pages/Agent";
import { WizardPage } from "./pages/Wizard";
import { ConsolePage } from "./pages/Console";
import { LinkPage } from "./pages/Link";
import { DocsPage } from "./pages/Docs";
import { AuditPage } from "./pages/Audit";

/** Hash routing — no server rewrites exist on the Bulletin virtual FS. */
function useHashRoute(): string {
  const [route, setRoute] = useState(() => window.location.hash.slice(1) || "/");
  useEffect(() => {
    const onChange = () => {
      setRoute(window.location.hash.slice(1) || "/");
      window.scrollTo(0, 0);
    };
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
          ? "read-only browsing in a browser"
          : "inside the Polkadot app: this page's Mandate account can sign"
      }`,
    });
  }, [env]);

  const [path, queryStr] = route.split("?");
  let page;
  if (path.startsWith("/agent/")) page = <AgentPage agentKey={path.slice("/agent/".length)} />;
  else if (path.startsWith("/audit")) page = <AuditPage query={new URLSearchParams(queryStr ?? "")} />;
  else if (path.startsWith("/agents")) page = <RegistryPage />;
  else if (path.startsWith("/create")) page = <WizardPage />;
  else if (path.startsWith("/console")) page = <ConsolePage env={env} />;
  else if (path.startsWith("/link")) page = <LinkPage env={env} query={new URLSearchParams(queryStr ?? "")} />;
  else if (path.startsWith("/docs") || path.startsWith("/guide")) page = <DocsPage />;
  // Inside the Polkadot app, Mandate opens on the owner's desk, not the website's front page.
  else page = env === "app" ? <ConsolePage env={env} /> : <LandingPage />;

  const active = (prefix: string) => (route.startsWith(prefix) ? "active" : "");

  return (
    <>
      <header className="masthead">
        <div className="masthead-inner">
          <a className="wordmark" href="#/">
            Mandate <small>studio</small>
          </a>
          {env === "app" ? (
            <nav>
              <a className={active("/console") || (route === "/" ? "active" : "")} href="#/console">Your agents</a>
              <a className={active("/audit")} href="#/audit">Audit</a>
              <a className={active("/docs") || active("/guide")} href="#/docs">Guide</a>
            </nav>
          ) : (
            <nav>
              <a className={active("/agents") || active("/agent/")} href="#/agents">Registry</a>
              <a className={active("/audit")} href="#/audit">Audit</a>
              <a className={active("/create")} href="#/create">Create</a>
              <a className={active("/console")} href="#/console">Console</a>
              <a className={active("/docs") || active("/guide")} href="#/docs">Guide</a>
            </nav>
          )}
          <span className="tier">{tierLabel(env)}</span>
          <ThemeToggle />
        </div>
      </header>
      <main>{page}</main>
      {/* the developer's audit tape: not on the owner's phone screens, where it means nothing */}
      {!(env === "app" && (path.startsWith("/console") || path.startsWith("/link") || path === "/")) && <TransparencyConsole />}
    </>
  );
}
