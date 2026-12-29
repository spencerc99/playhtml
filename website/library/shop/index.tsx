// ABOUTME: The lamp shop: buy a lamp for your site, and the money goes to keeping playhtml running.
// ABOUTME: Payment is pretend here. Every lamp is live and shared with everyone in the shop.

import { type FormEvent, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { entries } from "../catalog";
import { Code, libraryLink, Live, Page, startPlayhtml } from "../shell";
import { scriptLine } from "../snippets";

const lampEntry = entries.find((entry) => entry.tag === "play-lamp")!;

interface Lamp {
  shade: string;
  name: string;
  glow: string;
}

const lamps: Lamp[] = [
  { shade: "lantern", name: "Paper lantern", glow: "#ffd873" },
  { shade: "mushroom", name: "Mushroom", glow: "#ffb38a" },
  { shade: "moon", name: "Moon", glow: "#ffeeb0" },
  { shade: "pebbles", name: "Pebbles", glow: "#ffd2a1" },
  { shade: "jellyfish", name: "Jellyfish", glow: "#b9c8ff" },
  { shade: "tulip", name: "Tulip", glow: "#ffb3c1" },
  { shade: "cloud", name: "Cloud", glow: "#fff0c2" },
  { shade: "house", name: "Little house", glow: "#ffd15c" },
];

const Amounts = [1, 3, 5, 20];

interface Receipt {
  number: number;
  amount: number;
  name: string;
}

function LampDialog({ lamp, onClose }: { lamp: Lamp; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [amount, setAmount] = useState(3);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const buy = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name")).trim();
    setReceipt({
      number: 40 + Math.floor(Math.random() * 60),
      amount,
      name: name || "someone kind",
    });
  };

  const tag = `<play-lamp id="${lamp.shade}" shade="${lamp.shade}" glow="${lamp.glow}"></play-lamp>`;

  return (
    <dialog
      ref={dialog}
      className="shop-dialog"
      aria-label={lamp.name}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) dialog.current.close();
      }}
    >
      <div className="shop-dialog__lamp">
        <Live
          entry={lampEntry}
          id={`shop-${lamp.shade}-close-up`}
          values={{ shade: lamp.shade, glow: lamp.glow }}
        />
      </div>
      <div className="shop-dialog__text">
        <button
          type="button"
          className="shop-dialog__close"
          aria-label="close"
          onClick={() => dialog.current?.close()}
        >
          {"\u00d7"}
        </button>
        {receipt ? (
          <>
            <div className="shop-receipt">
              <b>play(html)store</b>
              <dl>
                <div>
                  <dt>{lamp.name}</dt>
                  <dd>${receipt.amount}</dd>
                </div>
                <div>
                  <dt>lamp number</dt>
                  <dd>{receipt.number}</dd>
                </div>
                <div>
                  <dt>kept by</dt>
                  <dd>{receipt.name}</dd>
                </div>
              </dl>
              <p>Thank you for keeping the lights on.</p>
            </div>
            <p>Paste it on your page. You can use it on as many as you like.</p>
            <Code code={`${tag}\n\n${scriptLine([lampEntry])}`} />
          </>
        ) : (
          <form onSubmit={buy}>
            <h2>{lamp.name}</h2>
            <fieldset>
              <legend>Pay what you want</legend>
              {Amounts.map((option) => (
                <label key={option}>
                  <input
                    type="radio"
                    name="amount"
                    checked={amount === option}
                    onChange={() => setAmount(option)}
                  />
                  <span>${option}</span>
                </label>
              ))}
            </fieldset>
            <label className="shop-dialog__name">
              Name for the receipt
              <input name="name" maxLength={30} autoComplete="off" />
            </label>
            <button className="shop-buy">buy for ${amount}</button>
            <p className="shop-dialog__small">
              It pays for playhtml's servers and the people who draw the lamps.
              Can't pay?{" "}
              <a href={libraryLink("component/", { c: "play-lamp" })}>
                Take it for free
              </a>
              .
            </p>
          </form>
        )}
      </div>
    </dialog>
  );
}

function ShopPage() {
  const [open, setOpen] = useState<Lamp | null>(null);
  return (
    <Page name="shop" bare>
      <div className="shop">
        <header>
          <h1>
            <a href={libraryLink("shop/")}>play(html)store</a>
          </h1>
          <p>
            Lamps for websites. Anyone who visits yours can switch it on and
            off.
          </p>
        </header>
        <ul>
          {lamps.map((lamp) => (
            <li
              key={lamp.shade}
              className={`shop-lamp shop-lamp--${lamp.shade}`}
            >
              <Live
                entry={lampEntry}
                id={`shop-${lamp.shade}`}
                values={{ shade: lamp.shade, glow: lamp.glow }}
              />
              <button type="button" onClick={() => setOpen(lamp)}>
                <b>{lamp.name}</b>
                <span>from $1</span>
              </button>
            </li>
          ))}
        </ul>
        <footer>
          <p>
            a <a href={libraryLink("")}>playhtml</a> store | stewarded by{" "}
            <a href="https://spencer.place/">spencer chang</a>
          </p>
        </footer>
      </div>
      {open ? <LampDialog lamp={open} onClose={() => setOpen(null)} /> : null}
    </Page>
  );
}

document.body.classList.add("is-shop");
createRoot(document.getElementById("root")!).render(<ShopPage />);
startPlayhtml();
