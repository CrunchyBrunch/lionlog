"use client";

import { MockMenuProvider } from "../infrastructure/mock-menu-provider.ts";
import { BrowserStaticPsuSnapshotStore } from "../infrastructure/psu/browser-static-snapshot-store.ts";
import { PsuMenuProvider } from "../infrastructure/psu/psu-menu-provider.ts";
import { MenuBrowser } from "./menu-browser.ts";

const snapshots = new BrowserStaticPsuSnapshotStore();
export const liveMenuBrowser = new MenuBrowser(new PsuMenuProvider(snapshots));
export const publishedMeals = () => snapshots.publishedMeals();
export const sampleMenuBrowser = new MenuBrowser(new MockMenuProvider());
