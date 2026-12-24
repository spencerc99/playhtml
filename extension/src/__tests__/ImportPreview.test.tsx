// ABOUTME: Verifies which identity choice the import preview offers, and what each option is called.
// ABOUTME: A new install continues as the person in the file; a browser in use is told it would be replaced.

import React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImportPreview } from "../components/TransferPanels";

vi.mock("../components/TransferPanels.scss", () => ({}));

const contents = {
  history: 2,
  you: true,
  youId: "pk_from_the_file",
  youColor: "#aa3366",
};

function renderPreview(identityInUse: boolean, hereId = "pk_in_this_browser") {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    createRoot(container).render(
      <ImportPreview
        title="we-were-online.json.gz"
        packedOn={null}
        contents={contents}
        choices={{ history: true, scraps: true, collages: true, you: true }}
        onChange={vi.fn()}
        who={identityInUse ? "here" : "file"}
        onWhoChange={vi.fn()}
        here={{ color: "#112233", id: hereId }}
        identityInUse={identityInUse}
        onImport={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
  });
  const options = Array.from(
    container.querySelectorAll(".transfer-card__choice"),
  ).map((option) => ({
    name: option.querySelector(".transfer-card__row-name")?.textContent,
    id: option.querySelector(".transfer-card__who-id")?.textContent,
    checked: option.querySelector("input")?.checked,
  }));
  return { container, options };
}

describe("ImportPreview identity choice", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("offers to continue as the person in the file in a new install", () => {
    const { options } = renderPreview(false);
    expect(options).toMatchObject([
      { name: "Keep being you", checked: true },
      { name: "Start fresh", checked: false },
    ]);
    expect(options[0].id).toContain("e_file");
  });

  it("keeps the identity in use unless the person chooses to replace it", () => {
    const { container, options } = renderPreview(true);
    expect(options).toMatchObject([
      { name: "Keep being you", checked: true },
      { name: "Replace identity with import", checked: false },
    ]);
    expect(options[0].id).toContain("rowser");
    expect(options[1].id).toContain("e_file");
    expect(container.textContent).toContain("export this browser first");
  });

  it("asks nothing when the file is from the identity already in use", () => {
    expect(renderPreview(true, contents.youId).options).toEqual([]);
  });
});
