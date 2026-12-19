import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { LearnTheBasics } from '@/components/ipo-detail/LearnTheBasics';
import { getGuide } from '@/lib/guides/guides-registry';

describe('LearnTheBasics', () => {
  it('SME links the SME rules guide, mainboard links the categories guide', () => {
    const sme = render(<LearnTheBasics isSme />).container;
    expect(sme.querySelector('a[href="/guides/sme-ipo-rules-explained"]')).not.toBeNull();
    const main = render(<LearnTheBasics isSme={false} />).container;
    expect(main.querySelector('a[href="/guides/ipo-categories-qib-nii-retail"]')).not.toBeNull();
  });
  it('every linked slug exists in the guide registry', () => {
    for (const isSme of [true, false]) {
      const { container } = render(<LearnTheBasics isSme={isSme} />);
      container.querySelectorAll('a').forEach((a) => {
        expect(getGuide(a.getAttribute('href')!.replace('/guides/', ''))).toBeDefined();
      });
      expect(container.querySelectorAll('a')).toHaveLength(3);
    }
  });
});
