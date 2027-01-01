import { useState } from 'react';
import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DesktopDropdown } from '@/components/layout/DesktopDropdown';

vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

const items = [
  { href: '/sme-ipo-prospectus', label: 'SME IPO Prospectus', description: 'Documents', iconName: 'FileText' as const },
];

function Header() {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      {['SME IPOs', 'Tools'].map((label) => (
        <DesktopDropdown
          key={label}
          label={label}
          items={items}
          isOpen={open === label}
          onOpenChange={(next) => setOpen(next ? label : null)}
        />
      ))}
    </>
  );
}

// A real browser sends the pointer events for a move before the mouse events; user-event and
// Playwright both interleave them, which hides faults that depend on the order.
function realMouseMove(from: Element, to: Element) {
  for (const [type, node, relatedTarget] of [
    ['pointerOut', from, to],
    ['pointerOver', to, from],
  ] as const) {
    const event = createEvent[type](node, { relatedTarget });
    Object.defineProperty(event, 'pointerType', { value: 'mouse' });
    fireEvent(node, event);
  }
  fireEvent.mouseOut(from, { relatedTarget: to });
  fireEvent.mouseOver(to, { relatedTarget: from });
}

const setup = () => {
  render(<Header />);
  const button = screen.getByRole('button', { name: 'SME IPOs' });
  const other = screen.getByRole('button', { name: 'Tools' });
  const expanded = () => button.getAttribute('aria-expanded') === 'true';
  return { user: userEvent.setup(), button, other, expanded };
};

describe('header dropdown', () => {
  it('stays open on the click that follows a mouse hover, and closes on the next', async () => {
    const { user, button, expanded } = setup();
    await user.hover(button);
    expect(expanded()).toBe(true);
    await user.click(button);
    expect(expanded()).toBe(true);
    await user.click(button);
    expect(expanded()).toBe(false);
    await user.click(button);
    expect(expanded()).toBe(true);
  });

  it('stays open on the first click after the pointer left and came back', async () => {
    const { user, button, expanded } = setup();
    await user.hover(button);
    await user.unhover(button);
    await user.click(button);
    expect(expanded()).toBe(true);
  });

  it('opens again by hover after another menu took its place', async () => {
    const { user, button, other, expanded } = setup();
    await user.hover(button);
    await user.hover(other);
    expect(expanded()).toBe(false);
    await user.click(button);
    expect(expanded()).toBe(true);
  });

  it('stays open when a mouse moves from the panel back up to its button', async () => {
    const { user, button, expanded } = setup();
    await user.hover(button);
    const link = screen.getAllByRole('link', { name: /SME IPO Prospectus/ })[0];
    realMouseMove(button, link);
    realMouseMove(link, button);
    expect(expanded()).toBe(true);
  });

  it('opens the other menu when a mouse moves from the panel to its button', async () => {
    const { user, button, other, expanded } = setup();
    await user.hover(button);
    const link = screen.getAllByRole('link', { name: /SME IPO Prospectus/ })[0];
    realMouseMove(button, link);
    realMouseMove(link, other);
    expect(expanded()).toBe(false);
    expect(other.getAttribute('aria-expanded')).toBe('true');
  });

  it('closes when a mouse leaves the panel for the page', async () => {
    const { user, button, expanded } = setup();
    await user.hover(button);
    const link = screen.getAllByRole('link', { name: /SME IPO Prospectus/ })[0];
    realMouseMove(button, link);
    realMouseMove(link, document.body);
    expect(expanded()).toBe(false);
  });

  it('opens and closes by tap on a touch screen', async () => {
    const { user, button, expanded } = setup();
    await user.pointer({ keys: '[TouchA]', target: button });
    expect(expanded()).toBe(true);
    await user.pointer({ keys: '[TouchA]', target: button });
    expect(expanded()).toBe(false);
  });

  it('works by keyboard: Tab, Enter, Tab to the link, Escape', async () => {
    const { user, button, expanded } = setup();
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(expanded()).toBe(true);
    await user.tab();
    expect(document.activeElement).toHaveAttribute('href', '/sme-ipo-prospectus');
    await user.keyboard('{Escape}');
    expect(expanded()).toBe(false);
  });
});
