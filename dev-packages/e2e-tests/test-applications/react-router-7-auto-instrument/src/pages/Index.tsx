import * as React from 'react';
import { Link } from 'react-router';

const Index = () => {
  return (
    <Link to="/users/5" id="navigation">
      navigate
    </Link>
  );
};

export default Index;
