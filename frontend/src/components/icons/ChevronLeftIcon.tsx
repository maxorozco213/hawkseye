import type { SVGProps } from 'react';
import { CHEVRON_LEFT_POINTS } from './iconPaths';

export function ChevronLeftIcon(props: SVGProps<SVGSVGElement>) {
   const { width = 24, height = 24, ...rest } = props;

   return (
      <svg
         width={width}
         height={height}
         viewBox="0 0 24 24"
         fill="none"
         stroke="currentColor"
         strokeWidth="2"
         strokeLinecap="round"
         strokeLinejoin="round"
         aria-hidden="true"
         {...rest}
      >
         <polyline points={CHEVRON_LEFT_POINTS} />
      </svg>
   );
}
