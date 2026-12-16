/* eslint-disable react/display-name -- pieces are plain drawing functions, never mounted as components */
import type { ReactNode } from "react";
import type { MenuItem } from "../domain/dining.ts";
import type { Look } from "../domain/food-guide.ts";
import type { Pick } from "../domain/everyday-plate.ts";

/**
 * Cut-paper food, drawn from what is on the plate. Every food draws itself in a circle of
 * radius 100 around 0,0. The same dish always draws the same way.
 */
type Random = () => number;

function randomFor(text: string): Random {
  let state = 2166136261;
  for (let i = 0; i < text.length; i++) state = Math.imul(state ^ text.charCodeAt(i), 16777619);
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 2246822507) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 13)) >>> 0) / 4294967296;
  };
}

const n = (value: number) => Math.round(value * 10) / 10;

/** A soft irregular outline. */
function blob(random: Random, radius: number, wobble = 0.12, points = 9, squash = 1) {
  const p = Array.from({ length: points }, (_, i) => {
    const angle = i / points * Math.PI * 2;
    const r = radius * (1 - wobble + random() * wobble * 2);
    return [Math.cos(angle) * r, Math.sin(angle) * r * squash] as const;
  });
  const at = (i: number) => p[(i + points) % points];
  let d = `M${n(at(0)[0])} ${n(at(0)[1])}`;
  for (let i = 0; i < points; i++) {
    const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += `C${n(b[0] + (c[0] - a[0]) / 6)} ${n(b[1] + (c[1] - a[1]) / 6)} ${n(c[0] - (e[0] - b[0]) / 6)} ${n(c[1] - (e[1] - b[1]) / 6)} ${n(c[0])} ${n(c[1])}`;
  }
  return d + "Z";
}

/** Pieces heaped from the edge inward, so the pile rises toward the middle. */
function heap(random: Random, count: number, radius: number, piece: (i: number, random: Random) => ReactNode) {
  return Array.from({ length: count }, (_, i) => {
    const t = Math.sqrt((count - i - 0.4) / count);
    const angle = i * 2.39996 + random() * 0.7;
    const turn = Math.round(random() * 360);
    return <g key={i} transform={`translate(${n(Math.cos(angle) * t * radius)} ${n(Math.sin(angle) * t * radius * 0.94)}) rotate(${turn})`}>{piece(i, random)}</g>;
  });
}

const one = <T,>(random: Random, list: readonly T[]) => list[Math.floor(random() * list.length)];
const under = (d: string) => <path d={d} transform="translate(3 7)" fill="#001E44" opacity=".16" />;

function base(random: Random, fill: string, radius = 84) {
  const d = blob(random, radius, 0.1);
  return <>{under(d)}<path d={d} fill={fill} /></>;
}

type Piece = (i: number, random: Random) => ReactNode;

const floret = (head: string, light: string, stem: string): Piece => (_, random) =>
  <g transform={`scale(${n(0.85 + random() * 0.35)})`}>
    <path d="M-6 4L-4 25Q0 29 4 25L6 4Z" fill={stem} />
    <circle cx="-13" cy="1" r="13" fill={head} /><circle cx="13" cy="1" r="13" fill={head} /><circle cx="0" cy="-10" r="16" fill={head} />
    <circle cx="-10" cy="-4" r="6" fill={light} /><circle cx="5" cy="-14" r="8" fill={light} /><circle cx="13" cy="-2" r="4.5" fill={light} />
  </g>;

const grain = (colors: readonly string[]): Piece => (_, random) =>
  <rect x="-8" y="-3.5" width="16" height="7" rx="3.5" fill={one(random, colors)} />;

const cube = (size: number, top: readonly string[], side: string): Piece => (_, random) => <>
  <rect x={-size / 2 + 2} y={-size / 2 + 5} width={size} height={size} rx={n(size * 0.2)} fill={side} />
  <rect x={-size / 2} y={-size / 2} width={size} height={size} rx={n(size * 0.2)} fill={one(random, top)} />
</>;

const leaf = (colors: readonly string[], vein: string): Piece => (_, random) => <>
  <path d="M0-27C14-30 18-18 23-13S26 6 19 13 7 29 0 29-17 22-21 13-27-3-22-13-14-25 0-27Z" fill={one(random, colors)} />
  <path d="M0-19V23M0-5L11-13M0 6L-12-2M0 14L10 7" stroke={vein} strokeWidth="2.4" fill="none" strokeLinecap="round" />
</>;

const strip = (colors: readonly string[], length = 46, width = 9): Piece => (_, random) =>
  <path d={`M${-length / 2} 0Q0 ${n(random() * 18 - 9)} ${length / 2} 0`} stroke={one(random, colors)} strokeWidth={width} fill="none" strokeLinecap="round" />;

const ball = (r: number, colors: readonly string[], shine: string): Piece => (_, random) =>
  <><circle r={r} fill={one(random, colors)} /><circle cx={n(-r * 0.3)} cy={n(-r * 0.35)} r={n(r * 0.28)} fill={shine} /></>;

const lump = (size: number, colors: readonly string[]): Piece => (_, random) =>
  <path d={blob(random, size, 0.2, 7)} fill={one(random, colors)} />;

const berry: Piece = () => <>
  <path d="M0 22C-20 12-24-12-10-18Q0-22 10-18C24-12 20 12 0 22Z" fill="#DB2F3A" />
  <path d="M-11-17Q0-27 11-17L4-12 0-18-4-12Z" fill="#4C9A3F" />
  <path d="M-7-5V-3M6-7V-5M0 4V6M-5 9V10M8 4V6" stroke="#FFD9A8" strokeWidth="2.6" strokeLinecap="round" />
</>;
const blueberry = ball(10, ["#33437F", "#46599C"], "#8EA0D8");

const herbs = (random: Random, radius: number, color = "#3F7A35", count = 9) =>
  heap(random, count, radius, () => <path d="M-5 0Q0-4 5 0Q0 4-5 0Z" fill={color} />);

function bowl(inside: string, children: ReactNode) {
  return <>
    <circle cx="3" cy="8" r="97" fill="#001E44" opacity=".16" />
    <circle r="97" fill="#FFFFFF" /><circle r="92" fill="none" stroke="#1E407C" strokeWidth="3" /><circle r="84" fill="#DCE6F1" />
    <circle r="79" fill={inside} />{children}
  </>;
}

function swirl(random: Random, colors: readonly string[], count: number, width: number, radius: number) {
  return Array.from({ length: count }, (_, i) => {
    const r = radius * (1 - i / count * 0.8), start = random() * 360, turn = 130 + random() * 130;
    const a = start * Math.PI / 180, b = (start + turn) * Math.PI / 180;
    const cx = (random() - 0.5) * 22, cy = (random() - 0.5) * 22;
    return <path key={i} d={`M${n(cx + Math.cos(a) * r)} ${n(cy + Math.sin(a) * r)}A${n(r)} ${n(r)} 0 ${turn > 180 ? 1 : 0} 1 ${n(cx + Math.cos(b) * r)} ${n(cy + Math.sin(b) * r)}`}
      stroke={colors[i % colors.length]} strokeWidth={width} fill="none" strokeLinecap="round" />;
  });
}

/** Two slices look like two slices. */
function copies(amount: number, most: number, spread: number, scale: number, piece: (i: number) => ReactNode) {
  const count = Math.max(1, Math.min(most, Math.round(amount)));
  return Array.from({ length: count }, (_, i) =>
    <g key={i} transform={count === 1 ? undefined : `translate(${n((i - (count - 1) / 2) * spread)} ${i % 2 ? 12 : -12}) scale(${scale})`}>{piece(i)}</g>);
}

const breast = "M-74 18C-86-24-50-60-6-58C34-56 78-42 84-8C89 22 52 34 26 46C-8 62-62 58-74 18Z";

function cutlet(random: Random, body: string, light: string, mark: string | null) {
  return <>{under(breast)}<path d={breast} fill={body} />
    <path d="M-62 12C-70-20-40-47-6-46C26-45 64-34 70-9C40-26-30-28-62 12Z" fill={light} />
    {mark && <path d="M-46-30L-24 40M-16-44L8 46M16-44L40 32M46-36L62 14" stroke={mark} strokeWidth="8" strokeLinecap="round" opacity=".75" />}
    {herbs(random, 46)}</>;
}

function slice(children: ReactNode, crust: string, body: string) {
  return <><path d="M3 101L-63-49Q3-84 70-49Z" fill="#001E44" opacity=".16" />
    <path d="M0 92L-66-56Q0-92 66-56Z" fill={body} strokeLinejoin="round" stroke={body} strokeWidth="6" />
    {children}<path d="M-66-57Q0-95 66-57" stroke={crust} strokeWidth="19" strokeLinecap="round" fill="none" /></>;
}

const round = (r: number, fill: string) => <><circle cx="4" cy="9" r={r} fill="#001E44" opacity=".16" /><circle r={r} fill={fill} /></>;

const greens = ["#4C9A3F", "#3B8236", "#6DB353"] as const;
// Draw only what the listing names. A pat of butter or sesame seeds nobody listed could mislead someone with an allergy.
type Draw = (random: Random, name: string, amount: number, sesame?: boolean) => ReactNode;

const dumplings: Draw = r => <>{heap(r, 5, 52, () => <>
  <path d="M-38 12A38 34 0 0 1 38 12Q0 26-38 12Z" fill="#F5DDAE" stroke="#D9AE68" strokeWidth="4" />
  <path d="M-24-4L-18 6M-8-14L-6-2M10-14L8-2M26-4L20 6" stroke="#D9AE68" strokeWidth="4" strokeLinecap="round" />
  <path d="M-30 13Q0 25 30 13" stroke="#B9742B" strokeWidth="6" fill="none" strokeLinecap="round" /></>)}{herbs(r, 60, "#4C9A3F", 12)}</>;

const draw: Readonly<Record<Look, Draw>> = {
  chicken: (r, name) => /fried|parmesan|nashville/i.test(name) ? cutlet(r, "#C9792B", "#E09A43", null)
    : /bbq|jerk|teriyaki|honey|stingin|huli|five/i.test(name) ? cutlet(r, "#A9522A", "#C96F3A", "#6E2F17")
    : /tinga|shredded|fajita|pollo/i.test(name) ? <>{base(r, "#B5622C", 78)}{heap(r, 30, 64, strip(["#E0A35C", "#D08A45", "#EDBB74"], 40, 12))}{herbs(r, 56)}</>
    : cutlet(r, "#D99B4E", "#EDBB74", /turkey/i.test(name) ? null : "#94571F"),
  steak: (r, name) => /barbacoa|carnitas|bulgogi|pernil|hash|tips/i.test(name)
    ? <>{base(r, "#6B3322", 80)}{heap(r, 28, 64, strip(["#8E4A2E", "#A85F3C", "#7A3B25"], 38, 14))}{herbs(r, 56)}</>
    : <>{[0, 1, 2, 3, 4].map(i => <g key={i} transform={`translate(${-56 + i * 28} ${-8 + (i % 2) * 8}) rotate(${n(-14 + r() * 8)})`}>
      <rect x="-15" y="-46" width="36" height="98" rx="17" fill="#001E44" opacity=".13" /><rect x="-18" y="-52" width="36" height="98" rx="17" fill="#6B3322" />
      <rect x="-11" y="-43" width="22" height="80" rx="11" fill="#B4574A" /></g>)}{herbs(r, 50)}</>,
  ribs: r => <>{[0, 1, 2, 3].map(i => <g key={i} transform={`translate(${-52 + i * 35} 0) rotate(${n(r() * 6 - 3)})`}>
    <rect x="-7" y="44" width="14" height="32" rx="6" fill="#F3E7D3" /><rect x="-16" y="-58" width="34" height="112" rx="15" fill="#7E3219" /><rect x="-9" y="-50" width="12" height="92" rx="6" fill="#B4552B" /></g>)}</>,
  ham: (r, _, amount) => copies(amount, 3, 50, 0.78, () => <>{base(r, "#D9788B", 74)}<path d={blob(r, 52, 0.1)} fill="#EE9FAE" /></>),
  fish: (r, name) => {
    if (/cake/i.test(name)) return <>{round(64, "#C98A3F")}<path d={blob(r, 50)} fill="#E0A95B" />{herbs(r, 34)}</>;
    const salmon = /salmon|tuna/i.test(name), body = "M-84 4C-60-42 20-52 62-30C88-16 90 16 62 30C18 52-58 46-84 4Z";
    return <>{under(body)}<path d={body} fill={salmon ? "#EE8A62" : "#E8CB90"} />
      {[-48, -20, 8, 36].map(x => <path key={x} d={`M${x}-32Q${x + 20} 0 ${x} 32`} stroke={salmon ? "#FBC2A6" : "#FFF1CC"} strokeWidth="6" fill="none" strokeLinecap="round" />)}
      <g transform="translate(48 40)"><circle r="25" fill="#F6C834" /><circle r="19" fill="#FFF0A8" /><path d="M0-17V17M-15-9L15 9M-15 9L15-9" stroke="#F6C834" strokeWidth="3" /></g>{herbs(r, 46)}</>;
  },
  shrimp: r => <>{heap(r, 9, 58, () => <><path d="M-18 12A20 20 0 1 1 14 14" stroke="#F2916B" strokeWidth="15" fill="none" strokeLinecap="round" />
    <path d="M-14-4L-6 2M-2-14L0-5M12-9L5-1" stroke="#FFD2BC" strokeWidth="3.5" strokeLinecap="round" /><path d="M14 14L24 20 13 25Z" fill="#E06A47" /></>)}</>,
  sausage: (r, name, amount) => /patty|veggie burger/i.test(name)
    ? copies(amount, 2, 78, 0.72, () => <>{round(66, "#8A4A2B")}<path d={blob(r, 50, 0.08)} fill="#A9643C" /></>)
    : <>{(amount < 2 ? [-1, 0] : [-1, 0, 1]).map(i => <g key={i} transform={`translate(${i * 8} ${i * 40 + (amount < 2 ? 18 : 0)}) rotate(${n(-12 + r() * 8)})`}>
      <rect x="-69" y="-9" width="146" height="33" rx="16" fill="#001E44" opacity=".14" /><rect x="-73" y="-16" width="146" height="33" rx="16" fill="#9B4A2A" />
      <path d="M-58-8H40" stroke="#C4714A" strokeWidth="6" strokeLinecap="round" /><path d="M-40-6L-30 9M-8-6L2 9M24-6L34 9" stroke="#6B2C16" strokeWidth="6" strokeLinecap="round" /></g>)}</>,
  bacon: r => <>{[0, 1, 2].map(i => <g key={i} transform={`translate(0 ${-44 + i * 42}) rotate(${n(r() * 10 - 5)})`}>
    <path d="M-78 0Q-58-22-38 0T0 0T38 0T78 0" stroke="#8E2F22" strokeWidth="27" fill="none" strokeLinejoin="round" /><path d="M-78 0Q-58-22-38 0T0 0T38 0T78 0" stroke="#F0B49A" strokeWidth="7" fill="none" /></g>)}</>,
  meatballs: r => <>{base(r, "#C23B22", 80)}{[[-30, -22], [30, -26], [0, 24], [47, 26], [-47, 28]].map(([x, y]) => <g key={x} transform={`translate(${x} ${y})`}>
    <circle r="27" fill="#7A4022" /><circle cx="-7" cy="-9" r="9" fill="#A2603A" /></g>)}{herbs(r, 50, "#5AA046")}</>,
  nuggets: r => <>{heap(r, 7, 56, () => <><path d={blob(r, 33, 0.14, 7, 0.72)} fill="#B8691F" /><path d={blob(r, 27, 0.14, 7, 0.68)} fill="#E2A040" /></>)}</>,
  falafel: r => <>{heap(r, 6, 48, () => <><circle r="27" fill="#7B4B1E" /><circle cx="-3" cy="-4" r="21" fill="#A06B2E" /><circle cx="-7" cy="-9" r="5" fill="#6C9440" /></>)}</>,
  tofu: r => <>{heap(r, 10, 60, cube(38, ["#F6E5BC", "#EFD398", "#E7BD72"], "#B97F36"))}{herbs(r, 56, "#4C9A3F")}</>,
  eggs: (r, _, amount) => copies(Math.max(2, amount), 3, 84, 0.72, () => <g transform={`rotate(${Math.round(r() * 50 - 25)})`}>
    {under("M0-74C36-74 56-24 56 12A56 56 0 0 1-56 12C-56-24-36-74 0-74Z")}<path d="M0-74C36-74 56-24 56 12A56 56 0 0 1-56 12C-56-24-36-74 0-74Z" fill="#FFFDF6" stroke="#E4D5B8" strokeWidth="5" />
    <circle cy="10" r="31" fill="#F2A91E" /><circle cx="-8" cy="1" r="9" fill="#FFD15C" /></g>),
  scramble: (r, name) => {
    const whites = /whites/i.test(name);
    return <>{base(r, whites ? "#DCCBA6" : "#E09A14")}{heap(r, 34, 70, lump(16, whites ? ["#FFFDF6", "#F7EEDC"] : ["#FFD54F", "#FFE07A", "#F9C532"]))}
      {/broccoli|spinach/i.test(name) && heap(r, 8, 50, () => <circle r="8" fill="#4C9A3F" />)}{/tomato/i.test(name) && heap(r, 6, 50, () => <circle r="8" fill="#D6402B" />)}
      {/mushroom/i.test(name) && heap(r, 6, 50, () => <path d="M-12 4A12 12 0 0 1 12 4Z" fill="#8C6A4C" />)}</>;
  },
  quiche: (r, name) => slice(<g transform="translate(0 -14)">{heap(r, 9, 34, () => <circle r="7" fill={/bacon|ham|salmon/i.test(name) ? "#C95B4B" : "#4C9A3F"} />)}</g>, "#B9742B", "#F7D774"),
  beans: (r, name) => {
    const colors = /black/i.test(name) ? ["#2E2430", "#43343F"] : /red|pinto|kidney/i.test(name) ? ["#8C3A2E", "#A4523F"] : /lentil/i.test(name) ? ["#8A6A35", "#A58345"] : ["#E6CC96", "#D9B876"];
    return <>{base(r, colors[0], 78)}{heap(r, 34, 70, (_, q) => <path d="M-13-2C-13-12 13-12 13-2S6 10 0 5-13 8-13-2Z" fill={one(q, colors)} stroke="#001E44" strokeOpacity=".18" strokeWidth="1.5" />)}{herbs(r, 46)}</>;
  },
  stirfry: (r, name) => <>{base(r, "#A65A23")}
    {heap(r, 12, 62, strip(/tofu|seitan|chick/i.test(name) ? ["#E3B765", "#CF9A45"] : /shrimp/i.test(name) ? ["#F2916B", "#F7AE8E"] : /eggplant/i.test(name) ? ["#6B3F6B", "#8C6A4C"] : ["#7E3F20", "#9A5428", "#C07A35"], 40, 17))}
    {heap(r, 6, 54, /asparagus/i.test(name) ? strip(["#5C9D45"], 48, 9) : floret("#3F8E3A", "#66B155", "#A7C77B"))}{heap(r, 6, 58, strip(["#D6402B", "#F0A52B"], 34, 8))}</>,
  stew: (r, name) => bowl(/masala|butter|tikka|tinga|chorizo/i.test(name) ? "#DE6B2A" : /saag|green/i.test(name) ? "#4F7F32" : /dal|daal|curry|aloo/i.test(name) ? "#E0A12B" : "#9C4423",
    <>{heap(r, 10, 50, lump(18, /paneer/i.test(name) ? ["#FFF3D6", "#F7E2B4"] : ["#F3C98A", "#C97B3C", "#EFB56A"]))}{herbs(r, 56, "#4C9A3F", 12)}</>),
  soup: (r, name) => bowl(/tomato|minestrone/i.test(name) ? "#D4492A" : /cheddar|potato/i.test(name) ? "#F1C45B" : /miso|onion|beef/i.test(name) ? "#B47B3A" : "#EBC06A",
    <>{/noodle/i.test(name) && swirl(r, ["#FFF0C2", "#F8DE98"], 8, 7, 56)}{heap(r, 9, 52, (i, q) => <circle r={n(6 + q() * 5)} fill={["#F0832B", "#5AA046", "#F7E3B3"][i % 3]} />)}{herbs(r, 50)}</>),

  burger: (r, name, _, sesame) => <><circle cx="4" cy="9" r="86" fill="#001E44" opacity=".16" /><path d={blob(r, 88, 0.06, 18)} fill="#66B155" /><circle r="79" fill={/veggie/i.test(name) ? "#80532B" : "#5E3020"} />
    {/cheese|mac/i.test(name) && <rect x="-64" y="-64" width="128" height="128" rx="8" transform="rotate(22)" fill="#FBB829" />}
    <circle cx="-2" cy="-5" r="71" fill="#C67A2C" /><circle cx="-5" cy="-9" r="62" fill="#DE9A46" /><path d="M-48-26C-36-54-4-62 18-56" stroke="#F0BC77" strokeWidth="9" strokeLinecap="round" fill="none" />
    {sesame ? heap(r, 15, 48, () => <ellipse rx="6" ry="3.6" fill="#FFF0CF" />) : <path d="M-30 22C-8 40 22 36 38 14" stroke="#C67A2C" strokeWidth="7" strokeLinecap="round" fill="none" />}</>,
  sandwich: (r, name, amount, sesame) => {
    if (/slider|bagel|muffin|biscuit/i.test(name)) return copies(amount, 2, 92, 0.66, () => <><path d={blob(r, 80, 0.06, 14)} fill="#66B155" transform="translate(0 6)" /><circle r="72" cy="3" fill="#6B3A22" />
      <circle r="66" cy="-5" fill="#D8923D" /><circle r="55" cx="-4" cy="-10" fill="#EBB364" />{sesame && heap(r, 9, 38, () => <ellipse rx="5" ry="3" fill="#FFF3D9" />)}</>);
    if (/croissant/i.test(name)) return <><path d="M-84 44C-74 20 74 20 84 44C60 62-60 62-84 44Z" transform="translate(3 10)" fill="#001E44" opacity=".16" /><path d="M-80 36C-60 62 60 62 80 36L74 52C50 74-50 74-74 52Z" fill="#D08A35" />
      <path d="M-84 32Q-60 50-40 36T0 38T40 36T84 32L74 48Q0 62-74 48Z" fill="#FFD04A" />{/bacon|sausage|ham/i.test(name) && <path d="M-74 32Q-50 44-28 32T18 34T74 30" stroke="#A63E25" strokeWidth="11" fill="none" strokeLinecap="round" />}
      <path d="M-92 34C-96 2-62-44 0-46C62-44 96 2 92 34C60 16-60 16-92 34Z" fill="#D08A35" /><path d="M-74 10C-58-18-30-34 0-35C30-34 58-18 74 10C40-6-40-6-74 10Z" fill="#E9AC57" />
      <path d="M-56-18L-44 18M-22-40L-16 12M22-40L16 12M56-18L44 18" stroke="#A8661F" strokeWidth="6" strokeLinecap="round" /></>;
    if (/steak|grinder|hoagie|\bsub\b|#\d/i.test(name)) {
      const greensIn = /#\d/.test(name), half = amount === 0.5;
      return <g transform={half ? "rotate(-20) scale(1.05)" : "rotate(-20)"}>
        <rect x={half ? -56 : -92} y="-30" width={half ? 120 : 192} height="78" rx="38" fill="#001E44" opacity=".16" /><rect x={half ? -60 : -96} y="-40" width={half ? 120 : 192} height="80" rx="39" fill="#C9822F" />
        <rect x={half ? -52 : -88} y="-28" width={half ? 104 : 176} height="54" rx="27" fill="#F3D49B" />
        {greensIn && <path d={half ? "M-46-4Q-34-22-20-6T6-6T32-6T46-4" : "M-82-4Q-68-22-54-6T-28-6T-2-6T24-6T50-6T80-4"} stroke="#66B155" strokeWidth="17" fill="none" strokeLinecap="round" />}
        {Array.from({ length: half ? 9 : 17 }, (_, i) => <g key={i} transform={`translate(${n((half ? -42 : -78) + i * (half ? 10.5 : 9.8))} ${n(r() * 18 - 7)}) rotate(${Math.round(r() * 80 - 40)})`}>
          <rect x="-13" y="-6" width="27" height="13" rx="6.5" fill={one(r, /chicken|turkey/i.test(name) ? ["#D9A05A", "#E8BC80", "#C98A45"] : greensIn ? ["#E58E9E", "#C95B4B", "#FBD36B"] : ["#7B3B24", "#93502F", "#A8623C"])} /></g>)}
        {!greensIn && <path d={half ? "M-40 2Q-24-14-8 2T24 2T42 0" : "M-74 2Q-58-14-42 2T-10 2T22 2T54 2T76 0"} stroke="#FFD568" strokeWidth="7" fill="none" strokeLinecap="round" />}
        {/mushroom/i.test(name) && heap(r, 5, 34, () => <path d="M-10 4A10 10 0 0 1 10 4Z" fill="#8C6A4C" />)}{/pepper/i.test(name) && heap(r, 5, 34, strip(["#4C9A3F", "#D6402B"], 22, 6))}
      </g>;
    }
    const [crust, crumb] = /focaccia|pinsa/i.test(name) ? ["#D69A4C", "#F3D49B"] : ["#B9772F", "#F2D3A0"];
    const filling = /grilled cheese/i.test(name) ? ["#FBB829", "#FFD568", "#FBB829"] : /beef|rachel|pastrami/i.test(name) ? ["#7B3B24", "#FBD36B", "#8D4A2D"]
      : ["#66B155", "#D6402B", /turkey|chicken|chik/i.test(name) ? "#EBC08A" : "#E58E9E"];
    return <>{(amount === 0.5 ? [1] : [-1, 1]).map(side => <g key={side} transform={amount === 0.5 ? "translate(0 -10) scale(1.1)" : `translate(${side * 42} ${side * 16 - 10}) rotate(${side * 8}) scale(.86)`}>
      <path d="M-54 64L0-48 58 64V84H-54Z" transform="translate(3 6)" fill="#001E44" stroke="#001E44" strokeWidth="10" strokeLinejoin="round" opacity=".13" />
      <path d="M-52 46L0-58 52 46Z" fill={crumb} stroke={crust} strokeWidth="12" strokeLinejoin="round" />
      {filling.map((color, i) => <path key={i} d={`M-54 ${54 + i * 8}Q-27 ${47 + i * 8} 0 ${54 + i * 8}T54 ${54 + i * 8}`} stroke={color} strokeWidth="9" fill="none" strokeLinecap="round" />)}
      <path d="M-54 80H54" stroke={crust} strokeWidth="12" strokeLinecap="round" /></g>)}</>;
  },
  hotdog: (_, name) => <g transform="rotate(-18)"><rect x="-82" y="-32" width="172" height="80" rx="38" fill="#001E44" opacity=".16" /><rect x="-86" y="-40" width="172" height="80" rx="38" fill="#D8923D" />
    <rect x="-78" y="-25" width="156" height="50" rx="24" fill="#F4D6A0" /><rect x="-94" y="-18" width="188" height="36" rx="18" fill="#A63E25" />
    <path d="M-70 0Q-58-14-46 0T-22 0T2 0T26 0T50 0T72 0" stroke={/verde/i.test(name) ? "#4C9A3F" : "#FBC52E"} strokeWidth="7" fill="none" strokeLinecap="round" /></g>,
  wrap: (r, name) => <>{[-1, 1].map(side => <g key={side} transform={`translate(${side * 36} ${side * 10}) rotate(${side * 14 + 8})`}><rect x="-29" y="-58" width="70" height="134" rx="28" fill="#001E44" opacity=".15" />
    <rect x="-34" y="-66" width="70" height="134" rx="28" fill="#EFCF96" /><path d="M-20-20L-10-12M8 10L18 18M-18 34L-8 42M10-4L16 2" stroke="#C08B45" strokeWidth="6" strokeLinecap="round" />
    <ellipse cx="1" cy="-50" rx="33" ry="21" fill="#F9E4BC" stroke="#E3B974" strokeWidth="4" />
    <g transform="translate(1 -50) scale(.36 .22)">{heap(r, 12, 64, i => <circle r="21" fill={["#66B155", "#D6402B", /falafel|bean|hummus/i.test(name) ? "#A06B2E" : "#B4663A"][i % 3]} />)}</g></g>)}</>,
  taco: (r, name, amount) => copies(amount, 3, 56, 0.74, () => <><path d="M-76 36A76 76 0 0 1 76 36Z" fill="#001E44" opacity=".16" transform="translate(3 8)" />
    {Array.from({ length: 9 }, (_, j) => { const a = Math.PI + (j + 0.5) / 9 * Math.PI; return <circle key={j} cx={n(Math.cos(a) * 62)} cy={n(16 + Math.sin(a) * 60)} r="17" fill={["#66B155", "#D6402B", /shrimp/i.test(name) ? "#F2916B" : "#7B3B24"][j % 3]} />; })}
    <path d="M-78 34A78 78 0 0 1 78 34Z" fill="#F2BE4E" stroke="#E2A22E" strokeWidth="5" strokeLinejoin="round" />{heap(r, 8, 26, () => <circle r="4" fill="#CF8C24" />)}</>),
  quesadilla: (r, _, amount) => copies(Math.max(2, amount), 3, 64, 0.82, i => <g transform={`rotate(${i * 24 - 12})`}><path d="M0 72L-64-40Q0-76 64-40Z" transform="translate(4 8)" fill="#001E44" opacity=".15" />
    <path d="M0 72L-64-40Q0-76 64-40Z" fill="#FBC23A" stroke="#FBC23A" strokeWidth="10" strokeLinejoin="round" /><path d="M0 62L-60-42Q0-76 60-42Z" fill="#EBC282" stroke="#D59C4C" strokeWidth="5" strokeLinejoin="round" />
    <g transform="translate(0 -18)">{heap(r, 7, 28, lump(8, ["#A96C2A"]))}</g></g>),
  pizza: (r, name, amount) => copies(amount, 2, 74, 0.8, i => <g transform={`rotate(${i ? 14 : -8})`}>{slice(<>
    <path d="M0 78L-55-48Q0-76 55-48Z" fill={/alfredo|ricotta|white|pesto/i.test(name) ? "#F7E7B6" : "#FFC94A"} />
    {([[0, -36], [-24, -22], [25, -20], [0, 4], [-8, 34], [34, -44], [-36, -46]] as const).map(([x, y], j) => <g key={j} transform={`translate(${x} ${y})`}>
      {/pepperoni|meat|sausage|bacon/i.test(name) ? <><circle r="12.5" fill="#B5301E" /><circle cx="-3" cy="-3" r="3.4" fill="#DB6A50" /></>
        : /veg|spinach|broccoli|mediterranean|mushroom|eggplant|pickle/i.test(name) ? (j % 2 ? <circle r="10" fill="#4C9A3F" /> : <path d="M-12 4A12 12 0 0 1 12 4Z" fill="#8C6A4C" />)
        : /chicken|shrimp|taco/i.test(name) ? (j % 2 ? <path d={blob(r, 12, 0.2, 6)} fill="#C97B3C" /> : <path d="M-10 0Q0-8 10 0Q0 8-10 0Z" fill="#4C9A3F" />)
        : /margherita|basil|pesto|vodka/i.test(name) ? (j % 2 ? <path d="M-12 0Q0-10 12 0Q0 10-12 0Z" fill="#3B8236" /> : <circle r="11" fill="#FFF8E7" />)
        : <path d={blob(r, 10, 0.25, 6)} fill={j % 2 ? "#FFE08A" : "#F3A92C"} />}</g>)}</>, "#C9822F", "#D4432A")}</g>),
  bun: (r, name, amount) => copies(amount, 2, 84, 0.7, () => <><circle cx="4" cy="9" r="76" fill="#001E44" opacity=".15" /><path d="M-80 8A80 72 0 0 1 80 8Z" fill="#FFF9EE" stroke="#E3D2B4" strokeWidth="4" />
    <path d="M-76 12Q-50 34-26 14T24 14T76 12L66 30Q0 56-66 30Z" fill={/tofu|vegan|spinach/i.test(name) ? "#C98A3F" : "#8A4424"} /><path d="M-64 10Q-40 24-18 10T24 10T62 10" stroke="#66B155" strokeWidth="11" fill="none" strokeLinecap="round" />
    <path d="M-78 30A80 56 0 0 0 78 30Q0 54-78 30Z" fill="#F1E1C6" />{herbs(r, 22)}</>),
  dumplings,
  ricebowl: (r, name) => {
    const top = /poke|tuna/i.test(name) ? ["#E8604C", "#F08A70"] : /shrimp|crab/i.test(name) ? ["#F2916B", "#FBC2A6"] : /falafel|lentil|daal|chickpea|masala/i.test(name) ? ["#C98325", "#E0A12B"] : ["#A65A23", "#C97B3C"];
    return bowl("#E9D7AE", <>{heap(r, 70, 74, grain(["#FFF8E6", "#FBEFD0", "#F4E3B9"]))}<g transform="translate(-18 -14)">{heap(r, 11, 36, lump(15, top))}</g>
      <g transform="translate(42 22) scale(.62)">{heap(r, 6, 34, leaf(greens, "#A9D38D"))}</g><g transform="translate(2 50)">{heap(r, 7, 22, i => <circle r="7" fill={i % 2 ? "#F0832B" : "#D6402B"} />)}</g>{herbs(r, 60)}</>);
  },
  saladbowl: (r, name) => bowl("#3B8236", <><g transform="scale(.94)">{heap(r, 15, 62, leaf(greens, "#A9D38D"))}</g>{heap(r, 6, 50, () => <><circle r="12" fill="#D6402B" /><circle r="7" fill="#F07B5F" /></>)}
    {heap(r, 7, 34, strip(/shrimp/i.test(name) ? ["#F2916B"] : /falafel|veget/i.test(name) ? ["#A06B2E"] : ["#D99B4E", "#C07A35"], 40, 15))}</>),
  fruitbowl: (r, name) => bowl(/yogurt|parfait/i.test(name) ? "#FFF6E4" : /pitaya|dragon/i.test(name) ? "#D6317A" : /medley|tropic/i.test(name) && !/acai/i.test(name) ? "#FBD36B" : "#5B2A6B", <>
    {[-38, -13, 12, 37].map(y => <g key={y} transform={`translate(-34 ${y})`}><circle r="19" fill="#F4D67E" /><circle r="14" fill="#FFF3C9" /><circle r="2.5" fill="#C89B3C" /></g>)}
    <g transform="translate(34 -24)">{heap(r, 9, 26, blueberry)}</g><g transform="translate(30 32)">{heap(r, 5, 22, berry)}</g>{heap(r, 12, 50, () => <circle r="4" fill="#C98A3F" />)}</>),
  noodles: r => <>{base(r, "#C98325", 86)}{swirl(r, ["#EDB95B", "#F5CF80", "#DFA03F"], 18, 8, 76)}{heap(r, 8, 54, strip(["#4C9A3F", "#D6402B", "#F0832B"], 30, 8))}{herbs(r, 56)}</>,
  pasta: (r, name) => {
    const plain = /buttered|^(?:\w+ )?pasta/i.test(name);
    const sauce = /alfredo/i.test(name) ? "#F1DDA8" : /pesto/i.test(name) ? "#7FA43B" : /vodka|cream/i.test(name) ? "#EE9460" : plain ? "#DDAE4E" : "#CB3E25";
    const pieces: Piece = /ravioli/i.test(name) ? () => <><rect x="-26" y="-26" width="52" height="52" rx="6" fill="#F1CB75" stroke="#DDAA48" strokeWidth="4" strokeDasharray="6 4" /><circle r="13" fill="#F9E0A3" /></>
      : /tortellini/i.test(name) ? i => <path d="M-15 8A16 16 0 1 1 15 8" stroke={["#F1CB75", "#9DBB55", "#EE9460"][i % 3]} strokeWidth="13" fill="none" strokeLinecap="round" />
      : i => <><rect x="-21" y="-8" width="42" height="16" rx="5" fill={i % 2 ? "#F6D68B" : "#EDC165"} /><path d="M-12-3H14" stroke="#FFEFC4" strokeWidth="3" strokeLinecap="round" /></>;
    return <>{base(r, sauce, 88)}{heap(r, /ravioli/i.test(name) ? 6 : /tortellini/i.test(name) ? 15 : 22, /ravioli/i.test(name) ? 54 : 68, pieces)}
      {!plain && !/alfredo/i.test(name) && heap(r, 6, 46, lump(11, [sauce]))}{herbs(r, 56, "#3B8236")}</>;
  },
  lasagna: () => <><rect x="-66" y="-52" width="146" height="124" rx="10" fill="#001E44" opacity=".16" /><rect x="-72" y="-62" width="146" height="124" rx="10" fill="#CB3E25" />
    <path d="M-72 14Q-54 4-36 14T0 14T36 14T74 14V-52A10 10 0 0 0 64-62H-62A10 10 0 0 0-72-52Z" fill="#FFD568" /><path d="M-70 32H72M-70 48H72" stroke="#F8E3AC" strokeWidth="7" />
    <path d="M-44-38Q-30-48-18-36M8-20Q24-32 38-18M-30-6Q-16-14-6-4M30-46Q42-50 50-42" stroke="#E08A2B" strokeWidth="8" fill="none" strokeLinecap="round" /></>,
  mac: r => bowl("#F3A11F", <>{heap(r, 32, 66, (_, q) => <path d="M-11 7A12 12 0 0 1 11 7" stroke={one(q, ["#FFD04A", "#FFDE7C", "#FBBD2D"])} strokeWidth="11" fill="none" strokeLinecap="round" />)}{herbs(r, 46)}</>),

  rice: (r, name) => {
    const [shadow, ...kernels] = /mexican|spanish|turmeric|saffron|southwest/i.test(name) ? ["#C98325", "#F2B441", "#F7C968", "#E79A2E"] : /brown/i.test(name) ? ["#8F6431", "#C49A62", "#D8B580", "#B4874D"]
      : /fried/i.test(name) ? ["#B98236", "#E7C384", "#F3D9A4", "#D7A95C"] : ["#CDB078", "#FFFBF0", "#FBF1D8", "#F2E2BC"];
    return <>{base(r, shadow, 82)}{heap(r, 105, 78, grain(kernels))}
      {/pea|vegetable|bean|fried/i.test(name) && heap(r, 11, 60, i => <circle r="6.5" fill={/black bean/i.test(name) ? "#2E2430" : i % 2 ? "#5AA046" : "#F0832B"} />)}{/cilantro|lime|herb/i.test(name) && herbs(r, 62, "#3F8E3A", 14)}</>;
  },
  grain: r => <>{base(r, "#A97A3C", 82)}{heap(r, 95, 76, (_, q) => <circle r={n(4.5 + q() * 2)} fill={one(q, ["#F1DCAE", "#E5C78C", "#FFF1CF", "#C8743C"])} />)}{herbs(r, 62, "#3F8E3A", 14)}</>,
  potatoes: (r, name, amount) => {
    if (/pierogi/i.test(name)) return dumplings(r, name, amount);
    if (/hash browns/i.test(name)) return <>{base(r, "#B98032", 78)}{heap(r, 42, 68, strip(["#F7D98B", "#E9B45F", "#FBE5A9", "#CF9238"], 30, 7))}</>;
    const sweet = /sweet/i.test(name);
    return <>{heap(r, 15, 66, (_, q) => <><rect x="-18" y="-13" width="39" height="33" rx="11" fill={sweet ? "#B5521C" : /red/i.test(name) ? "#A63E38" : "#B98032"} />
      <rect x="-20" y="-18" width="39" height="32" rx="11" fill={one(q, sweet ? ["#F08A35", "#F6A455"] : ["#F7D98B", "#F2C766", "#FBE5A9"])} /></>)}{herbs(r, 60, "#3F7A35", 14)}</>;
  },
  mash: (r, name) => <>{base(r, "#DDBB6C", 82)}<path d={blob(r, 73, 0.08)} fill="#FBEBBF" /><path d="M-46 8C-48-34 34-46 42-6C48 26-14 36-18 8C-20-8 8-12 12 2" stroke="#E9CB85" strokeWidth="9" fill="none" strokeLinecap="round" />
    {herbs(r, 56, /red/i.test(name) ? "#A63E38" : "#3F8E3A", 10)}</>,
  bakedpotato: r => { const skin = blob(r, 88, 0.05, 10, 0.66); return <g transform="rotate(-16)">{under(skin)}<path d={skin} fill="#9A6331" /><path d="M-56-4Q0-40 56-4Q0 34-56-4Z" fill="#FCEBB6" /><path d="M-36-6Q0-22 36-6M-28 6Q0-4 28 6" stroke="#EBCF8C" strokeWidth="5" fill="none" strokeLinecap="round" />{herbs(r, 28)}</g>; },
  fries: (r, name) => /chips/i.test(name) ? <>{heap(r, 14, 60, () => <path d={blob(r, 26, 0.12, 8, 0.8)} fill={one(r, ["#F6CE63", "#EDB945", "#FBDD8A"])} stroke="#D59A2C" strokeWidth="3" />)}</>
    : /tots|patty|latkes/i.test(name) ? <>{heap(r, 11, 58, () => <><rect x="-21" y="-14" width="42" height="30" rx="12" fill="#B9742B" /><rect x="-21" y="-17" width="42" height="28" rx="12" fill="#E3A13C" /></>)}</>
    : /curly/i.test(name) ? <>{heap(r, 13, 60, () => <path d="M-20 4C-20-18 14-18 14 0S-8 14-6 2" stroke={one(r, ["#E79A2E", "#F0B14C"])} strokeWidth="9" fill="none" strokeLinecap="round" />)}</>
    : <>{heap(r, 24, 58, (_, q) => <rect x="-35" y="-6" width="70" height="12" rx="3" fill={one(q, /sweet/i.test(name) ? ["#EE8230", "#F39A4E"] : ["#FFD25E", "#F7BE3E", "#FFE08C"])} stroke="#C98325" strokeOpacity=".45" strokeWidth="2" />)}</>,
  bread: (r, name) => { const flat = blob(r, 84, 0.08, 9, 0.8); return /naan|pita|flatbread/i.test(name) ? <>{under(flat)}<path d={flat} fill="#F2D6A2" />{heap(r, 11, 58, lump(10, ["#C98F48"]))}</>
    : <g transform="rotate(-12)">{[-1, 0, 1].map(i => <g key={i} transform={`translate(${i * 44} ${i * 6})`}><rect x="-21" y="-38" width="50" height="92" rx="18" fill="#001E44" opacity=".14" /><rect x="-25" y="-46" width="50" height="92" rx="18" fill="#C9822F" />
      <rect x="-18" y="-39" width="36" height="78" rx="13" fill="#F6DCA6" /><path d="M-6-18L2-10M4 8L10 14" stroke="#5AA046" strokeWidth="5" strokeLinecap="round" /></g>)}</g>; },
  bagel: (r, name) => <>{round(82, "#B9742B")}<circle r="70" cx="-3" cy="-4" fill="#DE9A46" /><circle r="24" fill="#F8FBFE" stroke="#9A5E20" strokeWidth="5" />
    {!/plain|assorted/i.test(name) && heap(r, 26, 66, (i, q) => /blueberry/i.test(name) ? blueberry(i, q) : <ellipse rx="5" ry="3" fill={i % 2 ? "#3A2A20" : "#FFF3D9"} />).slice(0, 16)}</>,
  biscuit: (r, name) => /muffin/i.test(name) ? <><circle cx="3" cy="8" r="72" fill="#001E44" opacity=".16" /><path d={blob(r, 74, 0.05, 16)} fill="#F4DDBE" /><circle r="60" fill={/corn/i.test(name) ? "#F2B441" : "#C9822F"} />
      <circle r="46" cx="-5" cy="-7" fill={/corn/i.test(name) ? "#FFD568" : "#DE9F52"} />{!/corn/i.test(name) && heap(r, 8, 40, ball(7, ["#33437F", "#5B3A22"], "#8EA0D8"))}</>
    : <>{round(72, "#D49743")}<circle r="62" cx="-2" cy="-4" fill="#F0C988" /><path d="M-36-12Q-10-28 22-18M-28 16Q4 4 38 14" stroke="#DBA557" strokeWidth="6" fill="none" strokeLinecap="round" /></>,
  pancakes: (r, name, amount) => {
    const count = Math.max(2, Math.min(3, Math.round(amount)));
    return <>{Array.from({ length: count }, (_, i) => <g key={i} transform={`translate(${i * -5} ${24 - i * 17})`}><circle cx="3" cy="7" r="74" fill="#001E44" opacity=".13" /><circle r="74" fill="#F2CF8B" /><circle r="69" cy="-4" fill="#C9822F" /><circle r="57" cy="-5" fill="#DE9F52" /></g>)}
      <g transform={`translate(${5 - count * 5} ${40 - count * 17})`}><path d="M-42-8C-40-38 34-42 44-12C48 6 34 8 32 26S14 34 12 14-8 10-16 24-44 18-42-8Z" fill="#8E4A17" opacity=".85" /><path d="M-26-10C-20-24 14-28 26-14" stroke="#C47A35" strokeWidth="6" fill="none" strokeLinecap="round" />
        {/blueberry/i.test(name) && heap(r, 7, 48, blueberry)}{/chocolate/i.test(name) && heap(r, 9, 50, () => <circle r="6" fill="#3F2314" />)}</g></>;
  },
  waffle: () => <>{round(84, "#B9742B")}<circle r="77" fill="#E5A94E" />{[-44, -15, 14, 43].flatMap(x => [-44, -15, 14, 43].map(y => Math.hypot(x, y) < 64 ? <rect key={x + "," + y} x={x - 11} y={y - 11} width="23" height="23" rx="4" fill="#C9822F" /> : null))}
    <path d="M-40-10C-38-44 38-46 44-12C50 12 28 10 26 30S8 34 6 16-12 12-18 24-42 16-40-10Z" fill="#8E4A17" opacity=".8" /></>,
  toast: (r, name) => {
    if (/sticks/i.test(name)) return <>{[-48, -16, 16, 48].map((x, i) => <g key={x} transform={`translate(${x} 0) rotate(${i % 2 ? 5 : -5})`}><rect x="-10" y="-60" width="28" height="130" rx="8" fill="#001E44" opacity=".14" /><rect x="-14" y="-66" width="28" height="130" rx="8" fill="#C9822F" /><rect x="-9" y="-60" width="18" height="116" rx="5" fill="#E9B45F" /></g>)}</>;
    const bread = "M-62-30C-76-66 76-66 62-30V56Q62 66 52 66H-52Q-62 66-62 56Z", avocado = /avocado/i.test(name);
    return <>{under(bread)}<path d={bread} fill="#B9742B" /><path d={bread} transform="scale(.86)" fill={avocado ? "#A9C95A" : "#F0C97F"} />{avocado ? heap(r, 12, 44, lump(12, ["#8DB440", "#C0DA78"]))
      : <><path d="M-36-22L36 40M-36 12L-4 42M6-34L40-4" stroke="#C98325" strokeWidth="6" strokeLinecap="round" opacity=".55" />{/berry|strawberry/i.test(name) && heap(r, 5, 34, berry)}</>}</>;
  },
  oatmeal: r => bowl("#CFA768", <>{heap(r, 40, 70, (_, q) => <ellipse rx="10" ry="6.5" fill={one(q, ["#F1DBB2", "#E9CB98", "#D3AE74"])} />)}<path d="M-34 4C-34-30 30-32 32 0C32 24-8 26-10 6" stroke="#A8661F" strokeWidth="6" strokeOpacity=".6" fill="none" strokeLinecap="round" /></>),

  broccoli: r => <>{heap(r, 11, 62, floret("#3F8E3A", "#66B155", "#A7C77B"))}</>,
  cauliflower: (r, name) => <>{heap(r, 11, 62, floret("#E3CF9B", "#FFFAEA", "#C9C58A"))}{/pepper/i.test(name) ? heap(r, 7, 56, strip(["#D6402B"], 30, 8)) : herbs(r, 60, "#C98325", 12)}</>,
  carrots: (r, name) => /baby/i.test(name) ? <>{heap(r, 14, 60, () => <><rect x="-25" y="-9" width="52" height="20" rx="10" fill="#C95A14" /><rect x="-26" y="-11" width="52" height="19" rx="9.5" fill={one(r, ["#F57F22", "#FA9440"])} /></>)}{herbs(r, 56)}</>
    : <>{heap(r, 19, 66, () => <><ellipse cx="1" cy="3" rx="19" ry="17" fill="#C95A14" /><ellipse rx="19" ry="16" fill="#F57F22" /><ellipse rx="10" ry="8" fill="#FFA552" /></>)}{herbs(r, 60)}</>,
  greens: r => <>{heap(r, 18, 62, leaf(["#2F7431", "#3F8E3A", "#5AA046"], "#9CCB7E"))}</>,
  greenbeans: (r, name) => <>{heap(r, 24, 50, strip(["#4C9A3F", "#3F8E3A", "#6DB353"], 74, 11))}{/pepper/i.test(name) && heap(r, 6, 46, strip(["#D6402B"], 40, 9))}</>,
  corn: (r, name) => <>{base(r, "#E39B17", 78)}{heap(r, 64, 72, () => <rect x="-7.5" y="-8.5" width="15" height="17" rx="5.5" fill={one(r, ["#FFD23F", "#FFE06E", "#FBC02D"])} />)}
    {/southwest|char/i.test(name) && heap(r, 12, 60, i => <rect x="-5" y="-5" width="11" height="11" rx="3" fill={i % 2 ? "#D6402B" : "#4C9A3F"} />)}</>,
  peas: (r, name) => /snow|snap/i.test(name) ? <>{heap(r, 15, 58, () => <path d="M-32 0Q0-20 32 0Q0 18-32 0Z" fill={one(r, ["#6DB353", "#57A048"])} stroke="#3F8E3A" strokeWidth="2" />)}{/carrot/i.test(name) && heap(r, 9, 54, () => <><ellipse rx="14" ry="12" fill="#F57F22" /><ellipse rx="7" ry="6" fill="#FFA552" /></>)}</>
    : <>{base(r, "#3F7F35", 74)}{heap(r, 48, 68, ball(10, ["#6DB353", "#57A048", "#82C268"], "#C1E5A8"))}</>,
  sprouts: r => <>{heap(r, 11, 60, () => <><circle cx="1" cy="4" r="22" fill="#6B5A22" /><circle r="22" fill="#79AE45" /><path d="M0-19V19M0-6L13-13M0 4L-14-4M0 12L12 5" stroke="#D4E7A2" strokeWidth="3.4" strokeLinecap="round" /></>)}</>,
  squash: (r, name) => /butternut/i.test(name) ? <>{heap(r, 16, 64, cube(34, ["#F79B2E", "#FBB14F"], "#C96A14"))}{herbs(r, 58)}</>
    : <>{heap(r, 15, 64, i => { const yellow = i % 2 === 1 && /yellow/i.test(name); return <><circle cx="1" cy="4" r="21" fill="#2F5F2B" /><circle r="21" fill={yellow ? "#F0B92B" : "#4C8F3D"} /><circle r="16" fill={yellow ? "#FFF0B5" : "#E5F0BE"} /><path d="M-6-4L-4-3M5-5L6-3M0 6L2 7" stroke="#B4C27C" strokeWidth="3" strokeLinecap="round" /></>; })}{herbs(r, 58, "#C98325")}</>,
  asparagus: r => <>{[-40, -20, 0, 20, 40].map((y, i) => <g key={y} transform={`translate(${n(r() * 12 - 6)} ${y}) rotate(${n(r() * 12 - 6)})`}><path d="M-74 0H54" stroke={i % 2 ? "#5C9D45" : "#6DB353"} strokeWidth="13" strokeLinecap="round" /><path d="M46-9Q84-7 88 0Q84 7 46 9Z" fill="#3B7A36" /><path d="M-40-5L-32 0M-12-5L-4 0M16-5L24 0" stroke="#3B7A36" strokeWidth="3.5" strokeLinecap="round" /></g>)}</>,
  mushrooms: r => <>{heap(r, 12, 58, () => <><path d="M-6 0H6L8 22Q0 27-8 22Z" fill="#EAD7BC" /><path d="M-23 4C-23-26 23-26 23 4Q0 12-23 4Z" fill={one(r, ["#9B7350", "#7F5A3B"])} /></>)}{herbs(r, 56)}</>,
  peppers: r => <>{heap(r, 22, 60, strip(["#D6402B", "#F0A52B", "#4C9A3F"], 52, 12))}</>,
  salad: (r, name) => /slaw/i.test(name) ? <>{base(r, "#C9D695", 76)}{heap(r, 38, 66, strip(["#F6F8E2", "#E3EDBB", "#F57F22", "#A05B9B"], 34, 6))}</>
    : <>{heap(r, 18, 64, leaf(/seaweed/i.test(name) ? ["#1F5B3A", "#2F7431"] : greens, "#A9D38D"))}{heap(r, 5, 48, () => <><circle r="14" fill="#D6402B" /><circle r="9" fill="#F07B5F" /></>)}
      {/caesar/i.test(name) ? heap(r, 6, 48, cube(18, ["#E9BE79"], "#B98032")) : heap(r, 4, 46, () => <><circle r="15" fill="#4C9A3F" /><circle r="12" fill="#E5F3C5" /></>)}</>,
  cucumber: (r, name) => <>{heap(r, 15, 62, i => i % 2 && /tomato/i.test(name) ? <><circle r="19" fill="#D6402B" /><circle r="12" fill="#F07B5F" /></> : <><circle r="20" fill="#3F8E3A" /><circle r="16.5" fill="#E5F3C5" /><circle r="7" fill="#CBE3A0" /></>)}</>,
  mixedveg: r => <>{heap(r, 6, 60, floret("#3F8E3A", "#66B155", "#A7C77B"))}{heap(r, 8, 60, () => <><ellipse rx="17" ry="15" fill="#F57F22" /><ellipse rx="9" ry="7" fill="#FFA552" /></>)}{heap(r, 7, 56, strip(["#6DB353", "#F0B92B"], 44, 10))}{heap(r, 5, 40, strip(["#D6402B"], 30, 9))}</>,

  apple: (r, name) => {
    if (/sliced/i.test(name)) return <>{heap(r, 8, 54, () => <path d="M-34-6Q0 30 34-6Q0 12-34-6Z" fill="#FFF4D2" stroke="#D6402B" strokeWidth="6" strokeLinejoin="round" />)}</>;
    const skin = "M0-46C30-72 84-50 78 6C74 52 40 84 18 78Q0 72-18 78C-40 84-74 52-78 6C-84-50-30-72 0-46Z", yellow = /yellow/i.test(name);
    return <>{under(skin)}<path d={skin} fill={yellow ? "#F2C53D" : "#CF3027"} /><path d="M-54-24C-46-42-30-46-20-42" stroke={yellow ? "#FFE79A" : "#EE7A68"} strokeWidth="10" strokeLinecap="round" fill="none" />
      <path d="M0-44Q-2-68 12-80" stroke="#6B3A1C" strokeWidth="7" fill="none" strokeLinecap="round" /><path d="M8-62Q32-88 52-70Q32-50 8-62Z" fill="#5AA046" /></>;
  },
  banana: () => { const skin = "M-84-26C-58 44 34 62 84-8C88-18 78-26 70-18C30 22-34 8-62-38C-72-50-90-42-84-26Z"; return <g transform="rotate(-12)">{under(skin)}<path d={skin} fill="#FFD23F" /><path d="M-74-28C-46 28 26 42 72-4" stroke="#E8AE1C" strokeWidth="6" fill="none" strokeLinecap="round" /><path d="M-78-36L-70-52" stroke="#7A5A1C" strokeWidth="11" strokeLinecap="round" /><circle cx="80" cy="-14" r="7" fill="#7A5A1C" /></g>; },
  orange: () => <>{round(76, "#F0841C")}<circle r="66" fill="#FFF1D4" />{Array.from({ length: 8 }, (_, i) => <path key={i} d="M0-8L20-50Q0-62-20-50Z" transform={`rotate(${i * 45})`} fill={i % 2 ? "#FBA13A" : "#F9922A"} strokeLinejoin="round" stroke="#FFC274" strokeWidth="2" />)}</>,
  berries: r => <>{heap(r, 13, 58, berry)}</>,
  melon: (r, name) => /water/i.test(name) ? <>{heap(r, 12, 60, cube(38, ["#E9485A", "#F26D78"], "#B52A3E"))}{heap(r, 10, 56, () => <ellipse rx="3" ry="5" fill="#2E1A1A" />)}</>
    : <>{heap(r, 12, 60, /honeydew/i.test(name) ? cube(38, ["#CFE59A", "#DDEEB5"], "#9DBF5D") : cube(38, ["#F9A04B", "#FBB871"], "#D4742A"))}</>,
  pineapple: r => <>{heap(r, 13, 60, () => <path d="M-19-13H19L13 17H-13Z" fill={one(r, ["#FFD23F", "#FFE06E"])} stroke="#E3A11A" strokeWidth="4" strokeLinejoin="round" />)}</>,
  grapes: (r, name) => <>{heap(r, 19, 58, /green/i.test(name) ? ball(18, ["#A9C95A", "#BBD774"], "#E4F0B8") : ball(18, ["#7B2A4E", "#93365F"], "#CE86A6"))}</>,
  mixedfruit: r => <>{heap(r, 6, 60, cube(34, ["#F9A04B", "#CFE59A"], "#C98325"))}{heap(r, 5, 50, berry)}{heap(r, 6, 56, ball(13, ["#7B2A4E", "#93365F"], "#CE86A6"))}{heap(r, 6, 44, blueberry)}</>,
  yogurt: (r, name) => bowl(/strawberry|raspberry/i.test(name) ? "#F9C7D0" : /blueberry/i.test(name) ? "#CFC6EA" : "#FBF3E2", <>
    <path d="M-44 6C-44-34 34-42 40-6C44 22-12 32-16 8" stroke="#FFFFFF" strokeWidth="13" fill="none" strokeLinecap="round" />{/berry/i.test(name) && <g transform="translate(8 -6)">{heap(r, 5, 22, /blueberry/i.test(name) ? blueberry : berry)}</g>}</>),
  cookie: (r, name) => /cake|brownie|bar|square/i.test(name) ? <><rect x="-52" y="-46" width="114" height="108" rx="10" fill="#001E44" opacity=".16" /><rect x="-58" y="-56" width="114" height="108" rx="10" fill={/chocolate|brownie|mud|velvet/i.test(name) ? "#4B2615" : "#D69A4C"} />
      <rect x="-58" y="-56" width="114" height="64" rx="10" fill={/chocolate|brownie|mud/i.test(name) ? "#6B3A22" : "#FFF1D4"} /></>
    : <>{round(76, "#C9822F")}<path d={blob(r, 66, 0.04, 13)} fill="#DE9F52" />{heap(r, 12, 54, lump(9, ["#4B2615"]))}</>,
  cup: (r, name) => <>{round(70, "#FFFFFF")}<circle r="66" fill="none" stroke="#1E407C" strokeWidth="4" /><circle r="58" fill={/strawberry|jamaica/i.test(name) ? "#D94A5E" : /mango|lemon/i.test(name) ? "#FBC23A" : "#B97B45"} />{heap(r, 4, 32, () => <rect x="-13" y="-13" width="26" height="26" rx="6" fill="#FFFFFF" opacity=".45" />)}</>,
  sauce: (_, name) => <>{round(60, "#FFFFFF")}<circle r="57" fill="none" stroke="#1E407C" strokeWidth="4" /><circle r="48" fill={/marinara|salsa|bbq|tomato|meat/i.test(name) ? "#C23B22" : /pesto|verde|chutney/i.test(name) ? "#6E9A35" : /mustard|syrup|honey|cheddar/i.test(name) ? "#E5A11C" : "#F3E2BA"} />
    <path d="M-22-6C-18-28 24-24 22 0" stroke="#FFFFFF" strokeOpacity=".5" strokeWidth="8" fill="none" strokeLinecap="round" /></>,
  other: r => <>{base(r, "#C98F48", 72)}<path d={blob(r, 56)} fill="#E5B870" />{herbs(r, 44)}</>,
};

// Where foods sit, by how many there are. The main dish takes the most room, nearest the eater.
const seats: Readonly<Record<number, readonly (readonly [number, number, number])[]>> = {
  1: [[200, 200, 134]],
  2: [[150, 226, 106], [276, 138, 80]],
  3: [[200, 274, 94], [124, 148, 78], [276, 148, 78]],
  4: [[134, 254, 80], [272, 258, 76], [136, 130, 72], [266, 132, 70]],
  5: [[200, 206, 58], [122, 138, 52], [280, 138, 52], [130, 278, 52], [272, 280, 52]],
};

export function PlateArt({ picks, plateKey, onPick }: {
  picks: readonly Pick[]; plateKey: string; onPick?: (id: string) => void;
}) {
  const shown = picks.slice(0, 5);
  const label = shown.length ? "Drawing of a plate with " + shown.map(p => p.item.food.name).join(", ") : "Drawing of an empty plate";
  return (
    <svg className="plate-art" viewBox="0 0 400 400" role="img" aria-label={label}>
      <circle cx="200" cy="207" r="191" fill="#000F26" opacity=".18" />
      <circle cx="200" cy="200" r="190" fill="#FFFFFF" />
      <circle cx="200" cy="200" r="180" fill="none" stroke="#1E407C" strokeWidth="4.5" /><circle cx="200" cy="200" r="172.5" fill="none" stroke="#96BEE6" strokeWidth="2.5" />
      <circle cx="200" cy="200" r="148" fill="#DFE9F4" /><circle cx="200" cy="202" r="144" fill="#F8FBFE" />
      {!shown.length && <g aria-hidden="true" transform="rotate(22 200 200)" fill="#1E407C">
        <path d="M152 111q-6 31-5 55c0 14 7 20 14 24l-5 84q-1 16 10 16t10-16l-5-84c8-4 14-10 14-24q1-24-5-55h-4l-1 49h-6l-1-49h-4l-2 49h-6v-49z"/>
        <path d="M232 112c-19 12-23 58-23 83q0 9 17 11l-5 68q-1 16 10 16t10-16l-3-158q0-8-6-4z"/>
      </g>}
      <g key={plateKey}>
        {shown.map(({ item, amount, guide }, i) => {
          const [x, y, size] = seats[shown.length][i];
          return <g key={item.id} transform={`translate(${x} ${y}) scale(${size / 100})`} onClick={onPick && (() => onPick(item.id))} className={onPick && "seat"}>
            <g className="lands" style={{ animationDelay: `${i * 90}ms` }}>{draw[guide.look](randomFor(item.food.name), item.food.name, amount, item.food.allergens?.includes("sesame"))}</g>
          </g>;
        })}
      </g>
    </svg>
  );
}

/** One food alone, for lists. */
export function FoodArt({ item, look }: { item: MenuItem; look: Look }) {
  const { name, allergens } = item.food;
  return <svg className="food-art" viewBox="-104 -104 208 208" aria-hidden="true">{draw[look](randomFor(name), name, 1, allergens?.includes("sesame"))}</svg>;
}
