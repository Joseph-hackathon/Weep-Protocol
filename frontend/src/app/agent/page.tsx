import type { Metadata, Viewport } from "next";
import { BrandLink } from "../Brand";
import SiteFooter from "../SiteFooter";
import AgentProfileView from "./AgentProfile";

export const metadata: Metadata = { title: "Settlement agent · Weep" };
export const viewport: Viewport = { themeColor: "#040208", viewportFit: "cover" };

/** The Weep settlement agent's identity, read live from ENS: what it does, its registry entry, its accounts. */
export default function Page() {
  return (
    <>
      <div className="void" aria-hidden>
        <div className="void-glow void-glow-a" />
        <div className="void-glow void-glow-b" />
        <div className="void-glow void-glow-c" />
        <div className="void-grain" />
      </div>
      <header className="site-header">
        <div className="page site-header-row">
          <BrandLink priority />
        </div>
      </header>
      <main className="site-main hero">
        <div className="page m-page i-page">
          <AgentProfileView />
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
