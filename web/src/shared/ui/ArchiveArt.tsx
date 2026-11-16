export default function ArchiveArt({ className = '' }: { className?: string }) {
  return (
    <svg className={`archive-art ${className}`} viewBox="0 0 260 180" fill="none" aria-hidden="true">
      <ellipse cx="139" cy="153" rx="94" ry="12" fill="currentColor" opacity=".08" />
      <circle cx="138" cy="89" r="70" fill="currentColor" opacity=".06" />
      <path d="m60 63 35-12 17 12 79-7 17 82-133 12z" fill="currentColor" opacity=".2" />
      <path d="m96 55-9-22m54 19 16-22" stroke="currentColor" strokeWidth="7" strokeLinecap="round" opacity=".5" />
      <rect
        x="75"
        y="55"
        width="115"
        height="90"
        rx="18"
        fill="currentColor"
        opacity=".65"
        transform="rotate(-8 132 100)"
      />
      <rect x="88" y="66" width="89" height="63" rx="12" fill="var(--surface)" transform="rotate(-8 132 100)" />
      <path
        d="m109 91 4 10m34-15-2 11m-22 16 8 3 8-5"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect
        x="176"
        y="28"
        width="41"
        height="49"
        rx="8"
        fill="var(--surface)"
        stroke="currentColor"
        strokeOpacity=".2"
        transform="rotate(13 196 52)"
      />
      <path d="m191 42 12 10-15 6z" fill="var(--pink)" opacity=".8" />
      <path d="m44 89 4 9 10 1-8 6 2 10-8-5-9 5 2-10-7-6 10-1z" fill="var(--pink)" opacity=".65" />
      <circle cx="220" cy="119" r="5" fill="currentColor" opacity=".4" />
      <path
        d="M57 32v12m-6-6h12M214 91v10m-5-5h10"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        opacity=".5"
      />
      <rect
        x="139"
        y="132"
        width="80"
        height="25"
        rx="12"
        fill="var(--surface)"
        stroke="currentColor"
        strokeOpacity=".15"
        transform="rotate(-8 179 144)"
      />
      <path d="m152 144 4 4 7-9" stroke="var(--ok)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="m173 142 31-4" stroke="currentColor" strokeWidth="3" strokeLinecap="round" opacity=".4" />
    </svg>
  );
}
