import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { PortfolioLinks } from './PortfolioLinks';

it('shows named destinations in author order and excludes unsafe links', () => {
  render(<PortfolioLinks links={[
    {label:'演示原型',url:'https://example.test/prototype'},
    {label:'危险入口',url:'javascript:alert(1)'},
    {label:'',url:'https://github.com/synthetic/project'}
  ]} />);
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    'https://example.test/prototype', 'https://github.com/synthetic/project'
  ]);
  expect(screen.getByRole('link',{name:'演示原型'})).toHaveAttribute('target','_blank');
  expect(screen.getByRole('link',{name:'演示原型'})).toHaveAttribute('rel','noopener noreferrer');
  expect(screen.getByText('example.test')).toBeVisible();
  expect(screen.getByRole('link',{name:'https://github.com/synthetic/project'})).toBeVisible();
  expect(screen.queryByText('危险入口')).not.toBeInTheDocument();
});

it('omits the list when no usable links exist', () => {
  const {container} = render(<PortfolioLinks links={[{label:'空地址',url:''}]} />);
  expect(container).toBeEmptyDOMElement();
});
