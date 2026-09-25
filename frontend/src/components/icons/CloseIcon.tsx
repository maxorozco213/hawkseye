import type { SVGProps } from 'react';
import { CLOSE_LINES } from './iconPaths';

export function CloseIcon(props: SVGProps<SVGSVGElement>) {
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
         {CLOSE_LINES.map((line, index) => (
            <line key={index} {...line} />
         ))}
      </svg>
   );
}
