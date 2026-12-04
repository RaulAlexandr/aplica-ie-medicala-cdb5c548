import TestRenderer, { act } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it } from 'vitest';
import { Layout } from './App';

// reception without the collab nav query would still render CollabNavLink, hence the QueryClient
it.each(['/patients', '/'])('closes the mobile menu after navigating to %s', async href => {
  const user = { id: 'u1', clinic_id: 'c1', full_name: 'Demo Fictiv', email: 'd@example.com', role: 'reception' as const };
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}><Layout user={user} onLogout={async () => {}}>x</Layout></QueryClientProvider></MemoryRouter>);
  });
  const toggle = () => renderer.root.findByProps({ className: 'nav-toggle' });
  await act(async () => { toggle().props.onClick(); });
  expect(toggle().props['aria-expanded']).toBe(true);
  const link = renderer.root.findAll(node => node.type === 'a' && node.props.href === href)[0];
  await act(async () => { link.props.onClick({ button: 0, defaultPrevented: false, preventDefault() {} }); });
  expect(toggle().props['aria-expanded']).toBe(false);
  renderer.unmount();
});
