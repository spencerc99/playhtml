// ABOUTME: Drop-in script for CDNs: <script type="module" src=".../playhtml/init.js">.
// ABOUTME: Loads the single-file browser build so a version-less URL never points at stale chunk hashes.
import { playhtml } from "./dist/playhtml.browser.js";

playhtml.init({});
