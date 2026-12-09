import { describe, it, expect } from 'vitest';
import {
  build_package_warnings,
  sum_package_reports,
} from '@/backup/run-outcome/package-item-reporter';

describe('sum_package_reports', () => {
  it('adds the counts and keeps every warning in report order', () => {
    const totals = sum_package_reports([
      { notebooks_detected: 1, section_files_backed_up: 2, warnings: ['a'] },
      { notebooks_detected: 0, section_files_backed_up: 0, warnings: [] },
      { notebooks_detected: 2, section_files_backed_up: 3, warnings: ['b', 'c'] },
    ]);

    expect(totals).toEqual({
      notebooks_detected: 3,
      section_files_backed_up: 5,
      warnings: ['a', 'b', 'c'],
    });
  });

  it('reports nothing for a run without reports', () => {
    expect(sum_package_reports([])).toEqual({
      notebooks_detected: 0,
      section_files_backed_up: 0,
      warnings: [],
    });
  });
});

describe('build_package_warnings', () => {
  it('writes no warning when the run saw no notebook', () => {
    const totals = { notebooks_detected: 0, section_files_backed_up: 4, warnings: ['ignored'] };

    expect(build_package_warnings(totals)).toEqual([]);
  });

  it('leads with the summary line, then the per-notebook warnings', () => {
    const totals = {
      notebooks_detected: 2,
      section_files_backed_up: 5,
      warnings: ['nb1 incomplete'],
    };

    expect(build_package_warnings(totals)).toEqual([
      'OneNote notebooks detected: 2 (5 section file(s) backed up as ordinary files).',
      'nb1 incomplete',
    ]);
  });
});
