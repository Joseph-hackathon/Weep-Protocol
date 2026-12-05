import Image from "next/image";
import Link from "next/link";
import { NET } from "./network";

/**
 * Bottom of every screen: a quiet credit for the network this build settles on, with Weep's documents and its X account in small
 * print either side of it, so the credit stays centred (and the landing flower still grows out of it).
 * Phones: the credit, then one centred row of links beneath it.
 * The lane directly above it is reserved for the floating island (see --island-zone in globals.css),
 * so adding the island later never moves this or overlaps page content.
 */
export const X_URL = "https://x.com/WeepProtocol";

export default function SiteFooter() {
  return (
    <footer className="site-footer has-legal">
      <nav className="footer-legal footer-legal-start" aria-label="Legal">
        <Link href="/terms">Terms</Link>
        <Link href="/privacy">Privacy</Link>
      </nav>
      {NET.id === "sepolia" ? (
        <a href="https://ethereum.org" target="_blank" rel="noreferrer" className="powered-by" aria-label="Settles on Ethereum Sepolia (opens ethereum.org in a new tab)">
          <span className="powered-by-text">Settles on</span>
          {/* The Ethereum mark, faceted in white for dark backgrounds, beside the wordmark */}
          <span className="powered-by-eth">
            <svg viewBox="0 0 256 417" width="10" height="16" aria-hidden focusable="false">
              <path fill="#fff" fillOpacity=".62" d="M127.961 0l-2.795 9.5v275.668l2.795 2.79 127.962-75.638z" />
              <path fill="#fff" fillOpacity=".95" d="M127.962 0L0 212.32l127.962 75.639V154.158z" />
              <path fill="#fff" fillOpacity=".62" d="M127.961 312.187l-1.575 1.92v98.199l1.575 4.6L256 236.587z" />
              <path fill="#fff" fillOpacity=".95" d="M127.962 416.905v-104.72L0 236.585z" />
              <path fill="#fff" fillOpacity=".35" d="M127.961 287.958l127.96-75.637-127.96-58.162z" />
              <path fill="#fff" fillOpacity=".75" d="M0 212.32l127.96 75.638v-133.8z" />
            </svg>
            <span className="powered-by-word">Ethereum</span>
          </span>
        </a>
      ) : (
        <a
          href="https://monad.xyz"
          target="_blank"
          rel="noreferrer"
          className="powered-by"
          aria-label="Powered by Monad (opens monad.xyz in a new tab)"
        >
          <span className="powered-by-text">Powered by</span>
          {/* Monad's lockup with the wordmark reversed to white for dark backgrounds; the mark keeps Monad purple */}
          <Image src="/monad-lockup-reverse.png" alt="" width={85} height={16} className="powered-by-logo" />
        </a>
      )}
      <nav className="footer-legal footer-legal-end" aria-label="More from Weep">
        <Link href="/how-money-moves">How money moves</Link>
        <a href={X_URL} target="_blank" rel="noreferrer" aria-label="Weep on X" className="footer-x">
          {/* The X mark, drawn in the footer's own colour */}
          <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden focusable="false">
            <path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
          </svg>
        </a>
      </nav>
    </footer>
  );
}
