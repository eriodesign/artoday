import type { ChoiceDisplay } from '@/components/ui/PropertyChoice'

export const mediaControls = {
  aspect: {
    label: '输出比例',
    options: ['original', '1:1', '3:4', '4:3', '16:9', '9:16', '4:5', '5:4', '2:3', '3:2'],
    display: {
      widget: 'ratio-grid', columns: 4, density: 'compact', automatic: 'original',
      primary: ['original', '1:1', '3:4', '4:3', '16:9', '9:16', '4:5', '5:4'],
    } satisfies ChoiceDisplay,
  },
  resolution: { display: { widget: 'segmented' } satisfies ChoiceDisplay },
}
