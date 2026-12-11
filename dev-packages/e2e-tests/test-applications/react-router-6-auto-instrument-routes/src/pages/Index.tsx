import * as React from 'react';
import { Link } from 'react-router-dom';

const Index = () => {
  return (
    <>
      <Link to="/users/5" id="to-user">
        user
      </Link>
      <Link to="/projects/1/views/2" id="to-view">
        view
      </Link>
      <Link to="/settings/tabs/general" id="to-tab">
        tab
      </Link>
    </>
  );
};

export default Index;
