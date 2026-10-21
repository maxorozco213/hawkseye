import type { SVGProps } from 'react';

interface Props extends SVGProps<SVGSVGElement> {
   active?: boolean;
}

export function FullscreenIcon({ active = false, width = 24, height = 24, ...rest }: Props) {
   const paths = active
      ? ['M9 4v5H4', 'M15 4v5h5', 'M9 20v-5H4', 'M15 20v-5h5']
      : ['M8 3H3v5', 'M16 3h5v5', 'M8 21H3v-5', 'M16 21h5v-5'];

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
         {paths.map((path) => <path key={path} d={path} />)}
      </svg>
   );
}
