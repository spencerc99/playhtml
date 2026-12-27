// ABOUTME: Checks that playhtml components render to HTML on a server.
// ABOUTME: Runs without a DOM, the way Next.js renders client components first.
import React from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import {
  CanMoveElement,
  PlayProvider,
  usePageData,
  usePeople,
  withSharedState,
} from "../index";

const Counter = withSharedState(
  { id: "counter", defaultData: { count: 3 } },
  ({ data }) => <button>{data.count}</button>,
);

function Visits() {
  const [visits] = usePageData("visits", 7);
  const { everyone } = usePeople();
  return <p>{`${visits} visits, ${everyone.length} here`}</p>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("renders default state on the server", () => {
  vi.stubGlobal("window", undefined);
  const html = renderToString(
    <PlayProvider>
      <Counter />
      <Visits />
      <CanMoveElement>
        <div id="card">card</div>
      </CanMoveElement>
    </PlayProvider>,
  );
  expect(html).toContain('<button can-play="" id="counter">3</button>');
  expect(html).toContain("7 visits, 0 here");
  expect(html).toContain('<div id="card" can-move="">card</div>');
});
