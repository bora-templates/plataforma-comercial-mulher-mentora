import { Toaster as SonnerToaster } from 'sonner';

// As cores do aviso ficam em src/novo/pele.css.
export function Toaster() {
  return <SonnerToaster theme="dark" position="top-right" />;
}
