import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { Automation, Scheduler } from './Scheduler';

vi.mock('../context/ProjectContext', () => ({
  useProjects: () => ({
    projects: [
      { id: 'p', title: 'Mar', videos: [
        { id: 'ready', title: 'Onda', status: 'VIDEO_GENERATED' },
        { id: 'unsure', title: 'Antigo', status: 'SCHEDULED' },
        { id: 'waiting', title: 'Em recuperação', status: 'STANDBY' },
      ] },
      { id: 'q', title: 'Floresta', videos: [
        { id: 'scheduled', title: 'Rio', status: 'SCHEDULED', scheduledDate: '2027-01-01T01:00:00Z' },
      ] },
    ],
    autoPilotLog: [{ id: 'log', projectTitle: 'Mar', message: 'Roteiro salvo', status: 'success', timestamp: '2026-10-10T10:00:00Z' }],
  }),
}));
vi.mock('../services/projectDataService', () => ({ isProjectDataConfigured: () => false }));
vi.mock('../services/automationService', () => ({ STEP_LABELS: {} }));
afterEach(cleanup);

it('separa prontos de agendados sem esconder agendamentos antigos sem data', () => {
  render(<MemoryRouter initialEntries={['/scheduler?view=ready']}><Scheduler /></MemoryRouter>);
  expect(screen.getByRole('link', { name: /Onda/ }).getAttribute('href')).toBe('/project/p/video/ready/editor?tab=publish');
  expect(screen.queryByText('Rio')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Lista' }));
  expect(screen.queryByText('Onda')).toBeNull();
  expect(screen.getByText(/31\/12\/2026, 22:00/)).toBeTruthy();
  expect(screen.getByText('Sem data confirmada')).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'q' } });
  expect(screen.queryByText('Antigo')).toBeNull();
  expect(screen.getByText('Rio')).toBeTruthy();
});

it('mantém histórico e pendências acessíveis mesmo após pausar todos os projetos', () => {
  render(<MemoryRouter initialEntries={['/automation?tab=runs']}><Automation /></MemoryRouter>);
  expect(screen.getByText('Roteiro salvo')).toBeTruthy();
  expect(screen.getByRole('link', { name: /Em recuperação/ }).getAttribute('href')).toBe('/project/p/video/waiting/editor');
});
