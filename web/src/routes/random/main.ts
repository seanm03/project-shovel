import { mount } from 'svelte';
import '../../styles/global.css';
import { createCoreClient } from '../../lib/core';
import RandomPage from './RandomPage.svelte';

const target = document.getElementById('app');
if (target) {
  mount(RandomPage, {
    target,
    props: { client: createCoreClient() },
  });
}
