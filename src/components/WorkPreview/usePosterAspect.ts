/**
 * 海报宽高比：`<img>` 加载完记下 `naturalWidth / naturalHeight`，供布局把舞台收成图片大小。
 * 两个浮层（详情 / 放大）共用一份 —— 判据必须一致，否则同一个舞台在两层会算成两种宽度。
 *
 * 为什么要收：舞台若按"吃掉整行"排，图片在里头 `contain` 居中、两侧留黑边，
 * 资料卡被推到最右，封面与卡片之间会空出几百像素 ⇒ 三者不成一组。
 * 收到图片大小之后，外层 `justify-content: center` 就能把「封面 + 间距 + 卡片」当成一组居中。
 *
 * ⚠️ 必须校验 `el === img.value`：换图是 `<transition>` + `:key`，过渡期**两张图并存**，
 *    上一张的 `load` 晚到时会把比例写回去 ⇒ 舞台按旧比例收，新图又变成黑边。
 */
import { ref } from 'vue';
import type { Ref } from 'vue';

export function usePosterAspect(img: Ref<HTMLImageElement | null>) {
    const aspect = ref(0);

    const onLoad = (e: Event) => {
        const el = e.target as HTMLImageElement;
        if (el !== img.value) return;
        if (!el.naturalWidth || !el.naturalHeight) return;
        aspect.value = el.naturalWidth / el.naturalHeight;
    };

    return { aspect, onLoad };
}
