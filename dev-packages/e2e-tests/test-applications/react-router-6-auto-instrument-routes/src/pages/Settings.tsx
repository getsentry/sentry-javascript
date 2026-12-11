import * as React from 'react';
import { useRoutes } from 'react-router-dom';
import Home from './Home';

const Settings = () => {
  const routes = useRoutes([{ path: 'tabs/:tab', element: <p id="tab">Tab</p> }]);
  return (
    <>
      {routes}
      <Home />
    </>
  );
};

export default Settings;
