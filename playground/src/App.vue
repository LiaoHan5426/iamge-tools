<template src="./workbench.html"></template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted } from "vue";
import * as imageTools from "image-tools";
import { mountWorkbench } from "./workbench";

let cleanup: (() => void) | undefined;
onMounted(() => {
  const root = document.querySelector<HTMLElement>("#app");
  if (root) cleanup = mountWorkbench(root, imageTools);
});
onBeforeUnmount(() => cleanup?.());
</script>
