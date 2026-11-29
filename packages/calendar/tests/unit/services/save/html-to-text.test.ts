import { describe, expect, it } from 'vitest';
import { html_to_text } from '@/services/save/html-to-text';

describe('html_to_text', () => {
  it('turns block ends into line breaks and drops other tags', () => {
    expect(html_to_text('<p>Agenda</p><div>One<br>Two</div><b>Bold</b>')).toBe(
      'Agenda\nOne\nTwo\nBold',
    );
  });

  it('drops style and script contents', () => {
    expect(html_to_text('<style>p{color:red}</style>Text<script>alert(1)</script>')).toBe('Text');
  });

  it('leaves no tag behind, however tags are nested', () => {
    expect(html_to_text('<scr<script>x</script>ipt>alert(1)</script>')).toBe('alert(1)');
    expect(html_to_text('<scr<b>ipt>a</scr<i>ipt><<b>script>b')).not.toMatch(/<\s*script/i);
  });

  it('decodes entities, but not an inherited object key', () => {
    expect(html_to_text('Tom &amp; Jerry &lt;3 &#228;&#xe4; &constructor;')).toBe(
      'Tom & Jerry <3 ää &constructor;',
    );
  });
});
