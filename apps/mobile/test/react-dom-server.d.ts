// `@types/react-dom` is not installed; the tests use this one function.
declare module 'react-dom/server' {
  export function renderToStaticMarkup(element: import('react').ReactNode): string;
}
