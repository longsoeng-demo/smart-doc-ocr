import { SVGAttributes } from 'react';

export default function AppLogoIcon(props: SVGAttributes<SVGElement>) {
    return (
        <svg {...props} viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path
                d="M5 11V7.5C5 6.11929 6.11929 5 7.5 5H11M21 5H24.5C25.8807 5 27 6.11929 27 7.5V11M27 21V24.5C27 25.8807 25.8807 27 24.5 27H21M11 27H7.5C6.11929 27 5 25.8807 5 24.5V21"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
            />
            <rect x="9.5" y="9.5" width="13" height="13" rx="2" stroke="currentColor" strokeWidth="1.8" opacity="0.9" />
            <path d="M12.5 14H19.5M12.5 18H17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
    );
}
