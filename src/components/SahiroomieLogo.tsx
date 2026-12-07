import React from 'react';

export const SAHIROOMIE_LOGO_SRC =
  '/assets/aistudio/Screenshot_2026-11-23-09-28-36-31_40deb401b9ffe8e1df2f1cc5ba480b12_c23cbe36.jpg';

interface SahiroomieLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  className?: string;
}

export const SahiroomieLogo: React.FC<SahiroomieLogoProps> = ({
  size = 'md',
  showWordmark = true,
  className = '',
}) => {
  const iconDims =
    size === 'sm'
      ? 'w-8 h-8 rounded-xl'
      : size === 'lg'
        ? 'w-12 h-12 rounded-2xl'
        : 'w-9 h-9 rounded-xl';

  const iconMark = (
    <div
      className={`inline-flex items-center justify-center overflow-hidden bg-white border border-black/10 shadow-sm shrink-0 select-none ${iconDims}`}
    >
      <img
        src={SAHIROOMIE_LOGO_SRC}
        alt={showWordmark ? '' : 'Sahiroomie'}
        aria-hidden={showWordmark ? true : undefined}
        className="w-full h-full object-cover scale-[1.36]"
      />
    </div>
  );

  if (!showWordmark) {
    return <span className={`inline-flex items-center shrink-0 ${className}`}>{iconMark}</span>;
  }

  const textDims =
    size === 'sm'
      ? 'text-[15px] tracking-tight'
      : size === 'lg'
        ? 'text-[22px] tracking-tight'
        : 'text-[17px] tracking-tight';

  return (
    <span className={`inline-flex items-center gap-2 shrink-0 select-none ${className}`}>
      {iconMark}
      <span className={`font-extrabold leading-none ${textDims}`}>
        <span style={{ color: 'var(--text-primary)' }}>Sahi</span>
        <span className="text-[#059669]">roomie</span>
      </span>
    </span>
  );
};
