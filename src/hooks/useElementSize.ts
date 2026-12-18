import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

export interface ElementSize {
  width: number;
  height: number;
}

/**
 * 监听元素内容区尺寸（clientWidth / clientHeight）。
 * 用于图片预览的「适应窗口」缩放计算。
 */
export function useElementSize<T extends HTMLElement>(): [RefObject<T>, ElementSize] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 });

  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const update = (): void => {
      setSize((prev) => {
        const next = { width: element.clientWidth, height: element.clientHeight };
        if (prev.width === next.width && prev.height === next.height) return prev;
        return next;
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  return [ref, size];
}
