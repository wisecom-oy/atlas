import { describe, expect, it } from 'vitest';
import { build_version_errors } from '@/backup/run-outcome/version-failure-errors';

describe('build_version_errors', () => {
  it('reports nothing for a run without version failures', () => {
    expect(build_version_errors(0)).toEqual([]);
  });

  it('counts failures no file is known for (issue #92)', () => {
    expect(build_version_errors(3)).toEqual([
      expect.stringMatching(/^3 version download\(s\) failed unexpectedly/),
    ]);
  });

  it('names each file whose version list failed and counts the rest (issue #1161)', () => {
    expect(build_version_errors(3, ['a.docx: versions not listed'])).toEqual([
      'a.docx: versions not listed',
      expect.stringMatching(/^2 version download\(s\) failed unexpectedly/),
    ]);
  });

  it('adds no count when every failure is named', () => {
    expect(build_version_errors(1, ['a.docx: versions not listed'])).toHaveLength(1);
  });
});
