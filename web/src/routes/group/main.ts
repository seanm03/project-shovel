import { mount } from 'svelte';
import '../../styles/global.css';
import { createCoreClient } from '../../lib/core';
import GroupPage from './GroupPage.svelte';

const target = document.getElementById('app');
if (target) {
  mount(GroupPage, {
    target,
    props: { client: createCoreClient() },
  });
}
